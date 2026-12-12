import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { isSubmoduleWorktreeRemovalRefusal } from '../../../../shared/worktree/removal/removal'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { translateWslOutputPath } from '../../command-runner/host-routing/wsl-path-translation'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import { WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS, getErrorCode } from '../worktree-operation-options'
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
  if (!(await isCheckoutCleanForRemoval(targetPath, execOptions))) {
    return false
  }
  if (
    !(await submoduleTipsReachableElsewhere(targetPath, execOptions, options).catch(() => false))
  ) {
    return false
  }
  await gitExecFileAsync(['submodule', 'deinit', '--all'], { ...execOptions, cwd: targetPath })
  // Reachability first, cleanliness last: a save during the scan must not hide behind the earlier clean result.
  const stillSafe =
    (await submoduleTipsReachableElsewhere(targetPath, execOptions, options).catch(() => false)) &&
    (await isCheckoutCleanForRemoval(targetPath, execOptions))
  if (!stillSafe) {
    // Deinit already cleared the checkouts; restore tracked contents so a refusal leaves the worktree usable.
    await gitExecFileAsync(['submodule', 'update', '--init', '--recursive'], {
      ...execOptions,
      cwd: targetPath
    }).catch(() => null)
    return false
  }
  await gitExecFileAsync(['worktree', 'remove', '--force', worktreePath], execOptions)
  return true
}

async function isCheckoutCleanForRemoval(
  targetPath: string,
  execOptions: Parameters<typeof gitExecFileAsync>[1]
): Promise<boolean> {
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
  return Boolean(status && !status.stdout.trim())
}

/** Initialized submodule stores (recursing nested gitlinks) plus retained stores whose checkout was deinitialized. */
async function collectSubmoduleStores(
  targetPath: string,
  execution: Parameters<typeof gitExecFileAsync>[1],
  runtimeOptions: Pick<GitRuntimeOptions, 'wslDistro'>
): Promise<string[]> {
  const stores = new Map<string, string>()
  // POSIX allows literal backslashes in names; only Windows paths need separator folding.
  const pathKey = (path: string): string =>
    (process.platform === 'win32' ? path.replaceAll('\\', '/') : path).replace(/\/+$/, '')
  const add = (store: string): void => {
    const key = pathKey(store)
    if (!stores.has(key)) {
      stores.set(key, store)
    }
  }
  const visited = new Set<string>()
  const queue = [targetPath]
  while (queue.length > 0) {
    const dir = queue.shift()
    if (!dir) {
      break
    }
    const visitKey = pathKey(dir)
    if (visited.has(visitKey)) {
      continue
    }
    visited.add(visitKey)
    const gitlinks = await readGitlinkPaths({
      ...execution,
      cwd: dir,
      timeout: execution.timeout ?? WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS
    })
    for (const gitlink of gitlinks) {
      const subPath = join(dir, gitlink)
      if (await isWorktreePathMissing(join(subPath, '.git'))) {
        continue
      }
      add(await resolveGitDir(subPath, runtimeOptions))
      queue.push(subPath)
    }
  }
  const rawAdminDir = (
    await gitExecFileAsync(['rev-parse', '--absolute-git-dir'], {
      ...execution,
      cwd: targetPath
    }).catch(() => null)
  )?.stdout.trim()
  // Retained stores are only discoverable here; an unknown admin dir must fail closed, not scan nothing.
  if (!rawAdminDir) {
    throw new Error('Could not resolve the worktree admin directory')
  }
  const adminDir = translateWslOutputPath(rawAdminDir, targetPath, runtimeOptions)
  await collectRetainedSubmoduleStores(join(adminDir, 'modules'), add, 0)
  return [...stores.values()]
}

async function collectRetainedSubmoduleStores(
  modulesDir: string,
  add: (store: string) => void,
  depth: number
): Promise<void> {
  if (depth > 32) {
    // An unscanned store could hide a private tip; refuse rather than report the partial scan as safe.
    throw new Error('Submodule store scan exceeded its depth limit')
  }
  // Only a missing modules dir means no retained stores; other failures must fail closed.
  const entries = await readdir(modulesDir, { withFileTypes: true }).catch((error: unknown) => {
    if (getErrorCode(error) === 'ENOENT') {
      return []
    }
    throw error
  })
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
  if (!gitlinks.some((path) => path.includes('\uFFFD'))) {
    return gitlinks
  }
  // A literal U+FFFD is valid; invalid bytes are not. Re-read as bytes and decode strictly (rare path).
  const { stdout } = await gitExecFileAsync(['ls-files', '--stage', '-z'], {
    cwd,
    env,
    wslDistro,
    signal,
    admissionTier,
    timeout,
    encoding: 'buffer',
    maxBuffer: Number.MAX_SAFE_INTEGER
  })
  const bytes = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const strictGitlinks: string[] = []
  for (const entryBytes of bytes.toString('latin1').split('\0')) {
    if (!entryBytes.startsWith('160000 ')) {
      continue
    }
    let entry: string
    try {
      entry = decoder.decode(Buffer.from(entryBytes, 'latin1'))
    } catch {
      throw new Error('Submodule path cannot be decoded losslessly')
    }
    strictGitlinks.push(entry.slice(entry.indexOf('\t') + 1))
  }
  return strictGitlinks
}
