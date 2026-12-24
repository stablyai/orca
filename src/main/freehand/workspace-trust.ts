import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import { runProcess } from '@orca/process-host'
import { isTooBroadToPreTrust } from '../../shared/agent-launch/permissions/workspace-pretrust-scope'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { splitByteOrderMark } from '../../shared/text/byte-order-mark'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  resolveHooksJsonWritePathAsync,
  withHooksJsonPathLock,
  writeHooksJsonAsync
} from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { resolveClaudeGitTrustRoot } from '../claude/configuration/claude-git-trust-root'
import { ConcurrentFileEditError } from '../filesystem/concurrent-file-edit-guard'

const MAX_TRUST_WRITE_ATTEMPTS = 3

type JsonObjectFile = {
  raw: string | null
  bom: string
  text: string | null
  config: Record<string, unknown>
}

async function readJsonObjectAsync(path: string): Promise<JsonObjectFile | null> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? { raw: null, bom: '', text: null, config: {} } : null
  }
  const { bom, text } = splitByteOrderMark(raw)
  const errors: ParseError[] = []
  const config: unknown = parse(text, errors)
  return errors.length === 0 && isPlainObject(config) ? { raw, bom, text, config } : null
}

async function withResolvedForms(pathValue: string): Promise<string[]> {
  try {
    return [pathValue, resolve(pathValue), await realpath(pathValue)]
  } catch {
    return [pathValue, resolve(pathValue)]
  }
}

async function projectKeyWouldTrustAHome(
  projectKey: string,
  homes: readonly (string | null | undefined)[]
): Promise<boolean> {
  const presentHomes = homes.filter((home): home is string => Boolean(home))
  if (presentHomes.length === 0) {
    return true
  }
  const [keyForms, ...homeFormLists] = await Promise.all([
    withResolvedForms(projectKey),
    ...presentHomes.map(withResolvedForms)
  ])
  const homeForms = homeFormLists.flat()
  return keyForms.some((form) => isTooBroadToPreTrust(form, homeForms))
}

function readProjectTrustLevel(
  projects: Record<string, unknown> | null,
  projectKey: string
): 'trusted' | 'untrusted' | undefined {
  if (!projects) {
    return undefined
  }
  const direct = projects[projectKey]
  if (direct === 'trusted' || direct === 'untrusted') {
    return direct
  }
  const normalizedTarget = normalizeRuntimePathForComparison(projectKey)
  for (const [key, value] of Object.entries(projects)) {
    if (
      (value === 'trusted' || value === 'untrusted') &&
      normalizeRuntimePathForComparison(key) === normalizedTarget
    ) {
      return value
    }
  }
  return undefined
}

/** Mirrors Freehand's `session.project_key(cwd)`: git toplevel of resolved cwd, else resolved cwd. */
export async function resolveFreehandProjectKey(workspacePath: string): Promise<string> {
  let canonicalPath = resolve(workspacePath)
  try {
    canonicalPath = await realpath(workspacePath)
  } catch {
    // Missing paths keep their resolved spelling.
  }
  try {
    const result = await runProcess({
      program: 'git',
      args: ['-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'],
      cwd: canonicalPath,
      timeoutMs: 2_000
    })
    const gitRoot = result.code === 0 ? result.stdout.trim() : ''
    if (gitRoot) {
      try {
        return await realpath(gitRoot)
      } catch {
        return gitRoot
      }
    }
  } catch {
    // Non-git folders or missing git fall back to the resolved folder path.
  }
  return canonicalPath
}

export function getFreehandHomeDir(env: Record<string, string | undefined>, home: string): string {
  const explicit = env.FREEHAND_HOME?.trim()
  return explicit ? resolve(explicit) : join(home, '.freehand')
}

/**
 * Optimistic compare-and-swap trust update serialized per resolved config path:
 * - shares `withHooksJsonPathLock` with Freehand hook install/remove
 * - re-reads on `ConcurrentFileEditError` so a concurrent Freehand denial (`untrusted`) always wins
 * - carries over an explicit `untrusted` decision from the linked worktree's main repository root
 */
async function writeFreehandTrustAsync(
  configPath: string,
  projectKey: string,
  mainRepoRoot: string | null
): Promise<void> {
  await withHooksJsonPathLock(configPath, async () => {
    for (let attempt = 0; attempt < MAX_TRUST_WRITE_ATTEMPTS; attempt++) {
      let writePath: string
      try {
        writePath = await resolveHooksJsonWritePathAsync(configPath)
      } catch (error) {
        if (error instanceof ConcurrentFileEditError) {
          continue
        }
        return
      }
      const file = await readJsonObjectAsync(writePath)
      if (!file) {
        return
      }
      const existingProjects = isPlainObject(file.config.projects) ? file.config.projects : null
      const currentLevel = readProjectTrustLevel(existingProjects, projectKey)
      // Respect an explicit user decision (`trusted` or `untrusted`).
      if (currentLevel === 'trusted' || currentLevel === 'untrusted') {
        return
      }
      const parentDenied =
        mainRepoRoot !== null &&
        normalizeRuntimePathForComparison(mainRepoRoot) !==
          normalizeRuntimePathForComparison(projectKey) &&
        readProjectTrustLevel(existingProjects, mainRepoRoot) === 'untrusted'
      const nextLevel = parentDenied ? 'untrusted' : 'trusted'
      const text = file.text ?? '{}'
      const edits = modify(text, ['projects', projectKey], nextLevel, {
        formattingOptions: { insertSpaces: true, tabSize: 2 }
      })
      const serialized = `${applyEdits(text, edits).trimEnd()}\n`
      const output = `${file.bom}${serialized}`
      try {
        await writeHooksJsonAsync(configPath, file.config, {
          serialized: output,
          expectedRaw: file.raw,
          expectedWritePath: writePath
        })
        return
      } catch (error) {
        if (!(error instanceof ConcurrentFileEditError)) {
          throw error
        }
      }
    }
  })
}

/** Pre-trust a workspace in `$FREEHAND_HOME/config.json` (`projects[projectKey] = "trusted"`),
 *  or carry over `"untrusted"` when this is a linked worktree of an explicitly untrusted repo. */
export async function markFreehandWorkspaceTrusted(
  workspacePath: string,
  env: Record<string, string | undefined>,
  home: string,
  homes: readonly (string | null | undefined)[] = [home]
): Promise<void> {
  const [projectKey, mainRepoRoot] = await Promise.all([
    resolveFreehandProjectKey(workspacePath),
    resolveClaudeGitTrustRoot(workspacePath)
  ])
  // Re-check after git-root resolution: a repo rooted at `$HOME` must never be pre-trusted.
  if (await projectKeyWouldTrustAHome(projectKey, homes)) {
    return
  }
  const configPath = join(getFreehandHomeDir(env, home), 'config.json')
  await writeFreehandTrustAsync(configPath, projectKey, mainRepoRoot)
}
