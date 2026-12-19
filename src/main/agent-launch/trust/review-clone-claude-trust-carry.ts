import { readFile, realpath } from 'node:fs/promises'
import { basename, dirname, posix, resolve, win32 } from 'node:path'
import { resolveGitCommonDirectory } from '../../../shared/git/metadata/git-common-directory'
import { resolveLocalClaudeTrustConfigAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import {
  toClaudeTrustKey,
  type ClaudeTrustConfigTarget
} from '../../claude/configuration/claude-folder-trust-file'
import type { AgentTrustLaunchContext } from './agent-workspace-trust'

/** Claude keys a git worktree's trust by its main repo root (the common dir's parent). */
async function claudeProjectRoot(path: string): Promise<string | null> {
  const commonDir = await resolveGitCommonDirectory(path).catch(() => null)
  return commonDir && basename(commonDir) === '.git' ? dirname(commonDir) : null
}

/** The folders the config marks trusted. */
async function trustedClaudeFolders(configFile: string): Promise<Set<string>> {
  const config: unknown = await readFile(configFile, 'utf8')
    .then((text) => JSON.parse(text))
    .catch(() => null)
  const projects =
    typeof config === 'object' && config !== null && 'projects' in config ? config.projects : null
  if (typeof projects !== 'object' || projects === null) {
    return new Set()
  }
  return new Set(
    Object.entries(projects)
      .filter(
        ([, entry]) =>
          typeof entry === 'object' &&
          entry !== null &&
          'hasTrustDialogAccepted' in entry &&
          entry.hasTrustDialogAccepted === true
      )
      .map(([folder]) => folder)
  )
}

async function claudeKeys(target: ClaudeTrustConfigTarget, path: string): Promise<string[]> {
  const forms = [
    resolve(path),
    ...(await realpath(path).then(
      (real) => [real],
      () => []
    ))
  ]
  return forms.flatMap((form) => {
    const claudePath = target.toClaudePath ? target.toClaudePath(form) : form
    return claudePath ? [toClaudeTrustKey(claudePath, target.keyStyle)] : []
  })
}

/**
 * A reviewer's clone is its own repo, so Claude asks again there. True when the Claude config this
 * launch reads already trusts the worker's tree the way Claude resolves it: its project root (the
 * main repo root for a worktree), the folder, or any parent of it.
 */
export async function claudeTrustsWorkerTree(
  sourcePath: string,
  clonePath: string,
  context: AgentTrustLaunchContext
): Promise<boolean> {
  const target = await resolveLocalClaudeTrustConfigAsync({
    workspacePath: clonePath,
    env: { ...process.env, ...context.env },
    claudeAuth: context.claudeAuth,
    wslDistro: context.wslDistro
  })
  if (!target) {
    return false
  }
  const trusted = await trustedClaudeFolders(target.configFile)
  const keyDirname = (target.keyStyle === 'win32' ? win32 : posix).dirname
  for (let key of await claudeKeys(target, sourcePath)) {
    while (!trusted.has(key)) {
      const parent = toClaudeTrustKey(keyDirname(key), target.keyStyle)
      if (parent === key) {
        break
      }
      key = parent
    }
    if (trusted.has(key)) {
      return true
    }
  }
  const projectRoot = await claudeProjectRoot(sourcePath)
  const rootKeys = projectRoot ? await claudeKeys(target, projectRoot) : []
  return rootKeys.some((key) => trusted.has(key))
}
