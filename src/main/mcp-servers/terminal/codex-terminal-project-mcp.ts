import { isUtf8 } from 'node:buffer'
import { constants } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../shared/file-access/cross-platform-path'
import { readNodeFileHandleWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'
import { readAgentConfigText } from '../agent-configs/agent-config-file-write'
import { codexSourceHome } from '../agent-configs/agent-mcp-config-locations'
import {
  parseAgentMcpConfigText,
  readAgentProjectMcpServerNames,
  valueAtKeyPath
} from '../agent-configs/agent-mcp-config-read'

const MAX_GIT_POINTER_BYTES = 64 * 1024

async function readGitPointer(file: string): Promise<string> {
  if (!(await lstat(file)).isFile()) {
    return ''
  }
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)
  )
  try {
    const { buffer } = await readNodeFileHandleWithinLimit(handle, MAX_GIT_POINTER_BYTES, {
      regularFileOnly: true
    })
    const isPadding = (byte: number) => byte === 32 || (byte >= 9 && byte <= 13)
    let start = 0
    let end = buffer.length
    while (start < end && isPadding(buffer[start]!)) {
      start++
    }
    while (end > start && isPadding(buffer[end - 1]!)) {
      end--
    }
    const pointer = buffer.subarray(start, end)
    return isUtf8(pointer) ? pointer.toString('utf8') : ''
  } finally {
    await handle.close()
  }
}

async function readGitDirectoryPointer(checkout: string): Promise<string | null> {
  const text = await readGitPointer(join(checkout, '.git'))
  const target =
    text.startsWith('gitdir:') && !text.includes('\n') ? parseGitdirMarkerPayload(text) : null
  return target ? resolve(checkout, target) : null
}

async function linkedWorktreeMainCheckout(checkout: string): Promise<string | null> {
  const gitDir = await readGitDirectoryPointer(checkout)
  if (!gitDir || !(await lstat(gitDir)).isDirectory()) {
    return null
  }
  const admin = await realpath(gitDir)
  const worktrees = dirname(admin)
  if (basename(worktrees) !== 'worktrees') {
    return null
  }
  const common = dirname(worktrees)
  const [backlink, commonPointer] = await Promise.all([
    readGitPointer(join(admin, 'gitdir')),
    readGitPointer(join(admin, 'commondir'))
  ])
  if (!backlink || !commonPointer) {
    return null
  }
  const registeredGitFile = resolve(admin, backlink)
  if (basename(registeredGitFile) !== '.git') {
    return null
  }
  // Compare the registered directory itself so a substituted .git symlink cannot prove ownership.
  const [registeredCheckout, registeredCommon] = await Promise.all([
    realpath(dirname(registeredGitFile)),
    realpath(resolve(admin, commonPointer))
  ])
  if (registeredCheckout !== checkout || registeredCommon !== common) {
    return null
  }
  // The pointer's spelling preserves the main checkout's trust key when it uses a path alias.
  const main = resolve(gitDir, '..', '..', '..')
  const mainGitFile = join(main, '.git')
  const mainGitDir = (await lstat(mainGitFile)).isDirectory()
    ? mainGitFile
    : await readGitDirectoryPointer(main)
  return mainGitDir && (await realpath(mainGitDir)) === common ? main : null
}

/** Add trusted parent layers within the checkout Orca is launching in. */
export async function codexTerminalAncestorMcpNames(
  cwd: string | undefined,
  checkout: string | undefined,
  env: NodeJS.ProcessEnv
): Promise<string[]> {
  if (
    !cwd ||
    !checkout ||
    !isAbsolute(cwd) ||
    !isAbsolute(checkout) ||
    !relativePathInsideRoot(checkout, cwd)
  ) {
    return []
  }
  const home = codexSourceHome({ env, homeDir: homedir(), platform: process.platform })
  const [realCwd, realCheckout, text] = await Promise.all([
    realpath(cwd).catch(() => null),
    realpath(checkout).catch(() => null),
    readAgentConfigText(join(home, 'config.toml'), { recoverHeld: false }).catch(() => null)
  ])
  const config = text && parseAgentMcpConfigText(text, 'toml')
  if (!realCwd || !realCheckout || !relativePathInsideRoot(realCheckout, realCwd) || !config) {
    return []
  }
  const markers = config.project_root_markers
  if (
    markers !== undefined &&
    !(Array.isArray(markers) && markers.length === 1 && markers[0] === '.git')
  ) {
    return []
  }
  const projects = config.projects
  if (!projects || typeof projects !== 'object' || Array.isArray(projects)) {
    return []
  }
  const trust = new Map(
    Object.entries(projects).map(([path, project]) => [
      normalizeRuntimePathForComparison(path),
      valueAtKeyPath(project, ['trust_level'])
    ])
  )
  if (![...trust.values()].includes('trusted')) {
    return []
  }

  const ancestors: string[] = []
  for (let dir = realCwd; ; dir = dirname(dir)) {
    const git = join(dir, '.git')
    const marker = await stat(git).catch(() => null)
    if (dir !== realCwd) {
      ancestors.push(dir)
    }
    if (
      marker?.isFile() ||
      (marker?.isDirectory() && (await stat(join(git, 'HEAD')).catch(() => null)))
    ) {
      const trustFor = (path: string) => trust.get(normalizeRuntimePathForComparison(path))
      let rootTrust = trustFor(dir) ?? (dir === realCheckout ? trustFor(checkout) : undefined)
      if (rootTrust === undefined && marker?.isFile()) {
        const main = await linkedWorktreeMainCheckout(dir).catch(() => null)
        if (main) {
          const realMain = await realpath(main).catch(() => null)
          rootTrust = (realMain ? trustFor(realMain) : undefined) ?? trustFor(main)
        }
      }
      const ownDirectories = ancestors.filter(
        (parent) => (trustFor(parent) ?? rootTrust) === 'trusted'
      )
      const names = await Promise.all(
        ownDirectories.map((parent) => readAgentProjectMcpServerNames('codex', parent))
      )
      return [...new Set(names.flatMap((layer) => [...layer]))]
    }
    if (dir === realCheckout || dir === dirname(dir)) {
      return []
    }
  }
}
