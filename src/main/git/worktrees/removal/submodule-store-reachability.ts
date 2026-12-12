import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { isSubmoduleWorktreeRemovalRefusal } from '../../../../shared/worktree/removal/removal'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import { WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS } from '../worktree-operation-options'
import type { RemoveWorktreeOptions } from '../worktree-operation-options'

/** Force-remove deletes a linked worktree's private submodule stores; every ref tip must be on a remote first. */
export async function submoduleTipsReachableElsewhere(
  targetPath: string,
  execution: Parameters<typeof gitExecFileAsync>[1],
  runtimeOptions: Pick<GitRuntimeOptions, 'wslDistro'>
): Promise<boolean> {
  const stores = await collectSubmoduleStores(targetPath, execution, runtimeOptions)
  for (const store of stores) {
    const tips = await submoduleStoreRefTips(store, targetPath, execution)
    for (const tip of tips) {
      const remote = await gitExecFileAsync(
        ['--git-dir', store, '--work-tree', targetPath, 'branch', '-r', '--contains', tip],
        { ...execution, cwd: targetPath }
      ).catch(() => null)
      if (!remote?.stdout.trim()) {
        return false
      }
    }
  }
  return true
}

/** Git refuses submodule worktrees even when clean; re-verify clean and that every submodule store tip is remote-reachable, then deinit and force-remove. */
export async function retryCleanSubmoduleWorktreeRemove(
  error: unknown,
  targetPath: string,
  worktreePath: string,
  options: RemoveWorktreeOptions,
  execOptions: Parameters<typeof gitExecFileAsync>[1]
): Promise<boolean> {
  const message = error instanceof Error ? error.message : String(error)
  if (!isSubmoduleWorktreeRemovalRefusal(message)) {
    return false
  }
  // Gate probes fail closed; deinit/force errors propagate so a partial retry never reads as the original refusal.
  const status = await gitExecFileAsync(
    [
      '-c',
      'core.quotePath=false',
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--ignore-submodules=none'
    ],
    { ...execOptions, cwd: targetPath }
  ).catch(() => null)
  if (!status || status.stdout.trim()) {
    return false
  }
  if (
    !(await submoduleTipsReachableElsewhere(targetPath, execOptions, options).catch(() => false))
  ) {
    return false
  }
  await gitExecFileAsync(['submodule', 'deinit', '--all'], { ...execOptions, cwd: targetPath })
  await gitExecFileAsync(['worktree', 'remove', '--force', worktreePath], execOptions)
  return true
}

/** Initialized submodule stores (recursing nested gitlinks) plus retained stores whose checkout was deinitialized. */
async function collectSubmoduleStores(
  targetPath: string,
  execution: Parameters<typeof gitExecFileAsync>[1],
  runtimeOptions: Pick<GitRuntimeOptions, 'wslDistro'>
): Promise<string[]> {
  const stores = new Map<string, string>()
  const add = (store: string): void => {
    const key = store.replaceAll('\\', '/').replace(/\/+$/, '')
    if (!stores.has(key)) {
      stores.set(key, store)
    }
  }
  const visited = new Set<string>()
  const queue = [targetPath]
  while (queue.length > 0) {
    const dir = queue.shift() as string
    const visitKey = dir.replaceAll('\\', '/').replace(/\/+$/, '')
    if (visited.has(visitKey)) {
      continue
    }
    visited.add(visitKey)
    const gitlinks = await readGitlinkPaths({
      ...execution,
      cwd: dir,
      timeout: execution.timeout ?? WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS
    }).catch(() => [] as string[])
    for (const gitlink of gitlinks) {
      const subPath = join(dir, gitlink)
      if (await isWorktreePathMissing(join(subPath, '.git'))) {
        continue
      }
      add(await resolveGitDir(subPath, runtimeOptions))
      queue.push(subPath)
    }
  }
  const adminDir = (
    await gitExecFileAsync(['rev-parse', '--absolute-git-dir'], {
      ...execution,
      cwd: targetPath
    }).catch(() => null)
  )?.stdout.trim()
  if (adminDir) {
    await collectRetainedSubmoduleStores(join(adminDir, 'modules'), add, 0)
  }
  return [...stores.values()]
}

async function collectRetainedSubmoduleStores(
  modulesDir: string,
  add: (store: string) => void,
  depth: number
): Promise<void> {
  if (depth > 32) {
    return
  }
  const entries = await readdir(modulesDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      continue
    }
    const store = join(modulesDir, entry.name)
    if (!(await isWorktreePathMissing(join(store, 'HEAD')))) {
      add(store)
      await collectRetainedSubmoduleStores(join(store, 'modules'), add, depth + 1)
    } else {
      // A name with a slash nests the store below a HEAD-less segment; keep descending.
      await collectRetainedSubmoduleStores(store, add, depth + 1)
    }
  }
}

async function submoduleStoreRefTips(
  store: string,
  targetPath: string,
  execution: Parameters<typeof gitExecFileAsync>[1]
): Promise<ReadonlySet<string>> {
  const { stdout } = await gitExecFileAsync(
    ['--git-dir', store, '--work-tree', targetPath, 'for-each-ref', '--format=%(objectname)'],
    { ...execution, cwd: targetPath }
  )
  const tips = new Set(
    stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  )
  const head = (await readFile(join(store, 'HEAD'), 'utf8').catch(() => '')).trim()
  if (/^[0-9a-f]{40,64}$/i.test(head)) {
    tips.add(head)
  }
  return tips
}

/** Stream the index keeping only gitlinks; a large repository's full listing exceeds the buffered cap. */
export async function readGitlinkPaths(
  execution: Parameters<typeof gitExecFileAsync>[1]
): Promise<string[]> {
  const { cwd, env, wslDistro, signal, admissionTier, timeout } = execution
  const gitlinks: string[] = []
  const keepGitlink = (entry: string): void => {
    if (entry.startsWith('160000 ')) {
      gitlinks.push(entry.slice(entry.indexOf('\t') + 1))
    }
  }
  let carry = ''
  await gitStreamStdout(['ls-files', '--stage', '-z'], {
    cwd,
    env,
    wslDistro,
    signal,
    admissionTier,
    timeoutMs: timeout,
    // Only gitlink paths are retained, so index size is not a memory risk.
    maxBuffer: Number.MAX_SAFE_INTEGER,
    maxStderrBuffer: 64 * 1024,
    onStdout: (chunk) => {
      const entries = (carry + chunk).split('\0')
      carry = entries.pop() ?? ''
      entries.forEach(keepGitlink)
    }
  })
  keepGitlink(carry)
  return gitlinks
}
