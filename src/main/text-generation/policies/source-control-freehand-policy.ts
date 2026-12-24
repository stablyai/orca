import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { findOptionOccurrence } from '../../../shared/cli/command-option-occurrence'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import {
  generationOptionTokens,
  type GenerationArgument
} from '../../../shared/source-control/ai/generation/generation-argument'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import {
  resolveHooksJsonWritePathAsync,
  withHooksJsonPathLock
} from '../../agent-hooks/installation/configuration/hooks-json-write-async'
import { fileIdentityKey } from '../../filesystem/file-identity-key'
import { TEXT_TASK_DIRECTORY } from '../prompts/source-control-prompt-files'
import type { LocalGenerationTarget } from '../source-control-text-generation-types'

const FREEHAND_VALUE_OPTIONS = [
  '-p',
  '--print',
  '--model',
  '--effort',
  '--provider',
  '--api-base',
  '--api-key-env'
] as const

const FREEHAND_SESSION_FLAGS = ['-c', '--continue', '--resume', '--fork', '--fork-session'] as const

const REFRESHED_TOKEN_FIELDS = [
  'access_token',
  'refresh_token',
  'token_type',
  'expires_at',
  'scopes',
  'plan_usage',
  'saved_at',
  'id_token'
] as const

export const FREEHAND_TEXT_TASK_DENY_PRE_BASH_COMMAND =
  'echo "Tool execution is disabled for Orca text generation" >&2; exit 1'

const freehandHomeGenerationQueues = new Map<string, Promise<void>>()

function resolveFreehandHomeBase(
  target: LocalGenerationTarget,
  commandEnv?: Record<string, string>
): string {
  const explicit = (commandEnv?.FREEHAND_HOME ?? target.env?.FREEHAND_HOME)?.trim()
  return explicit || '~/.freehand'
}

/** Resolves the real local `$FREEHAND_HOME` directory before policy staging redirects it. */
export function resolveLocalFreehandHomeDir(
  target: LocalGenerationTarget,
  commandEnv?: Record<string, string>
): string {
  const homeBase = resolveFreehandHomeBase(target, commandEnv)
  const userHome =
    process.platform === 'win32'
      ? (target.env?.USERPROFILE ?? homedir())
      : (target.env?.HOME ?? homedir())
  const expanded =
    homeBase === '~'
      ? userHome
      : homeBase.startsWith('~/') || homeBase.startsWith('~\\')
        ? path.join(userHome, homeBase.slice(2))
        : homeBase
  return path.resolve(target.cwd, expanded)
}

/** Serializes concurrent Orca Freehand text-generation runs sharing one FREEHAND_HOME so rotating refresh tokens cannot race. */
export async function withFreehandHomeGenerationLock<T>(
  homeDir: string,
  run: () => Promise<T>
): Promise<T> {
  const lockKey = fileIdentityKey(homeDir)
  const previous = freehandHomeGenerationQueues.get(lockKey) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  freehandHomeGenerationQueues.set(lockKey, tail)
  await previous
  try {
    return await run()
  } finally {
    release()
    if (freehandHomeGenerationQueues.get(lockKey) === tail) {
      freehandHomeGenerationQueues.delete(lockKey)
    }
  }
}

function parseAuthObject(raw: string): Record<string, unknown> | null {
  try {
    const trimmed = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).trim()
    if (!trimmed) {
      return null
    }
    const parsed: unknown = JSON.parse(trimmed)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function isAccountRefreshed(
  stagedAccount: Record<string, unknown> | null,
  tempAccount: Record<string, unknown>
): boolean {
  const nextRefresh = tempAccount.refresh_token
  // Never propagate cleared tokens from a failed refresh back to the user's real auth.json.
  if (typeof nextRefresh !== 'string' || nextRefresh.length === 0) {
    return false
  }
  if (!stagedAccount) {
    return true
  }
  if (nextRefresh !== stagedAccount.refresh_token) {
    return true
  }
  if (
    typeof tempAccount.access_token === 'string' &&
    tempAccount.access_token.length > 0 &&
    tempAccount.access_token !== stagedAccount.access_token
  ) {
    return true
  }
  return (
    typeof tempAccount.expires_at === 'number' &&
    Number.isFinite(tempAccount.expires_at) &&
    (typeof stagedAccount.expires_at !== 'number' ||
      tempAccount.expires_at > stagedAccount.expires_at)
  )
}

async function writePrivateJsonAtomically(
  writePath: string,
  data: Record<string, unknown>
): Promise<void> {
  const dir = path.dirname(writePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = path.join(dir, `.auth.${process.pid}.${randomUUID()}.tmp`)
  const content = `${JSON.stringify(data, null, 1)}\n`
  try {
    await writeFile(tmp, content, { encoding: 'utf8', mode: 0o600 })
    await chmod(tmp, 0o600).catch(() => {})
    await rename(tmp, writePath)
    await chmod(writePath, 0o600).catch(() => {})
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * Persists rotated OAuth tokens written by Freehand inside a temporary FREEHAND_HOME back into
 * the user's real `auth.json`, matching per-account CAS on the staged refresh token so concurrent
 * refreshes and unrelated fields (other accounts, `api_keys`) are never clobbered.
 */
export async function syncRefreshedFreehandAuthAsync(
  tempDir: string,
  sourceAuthPath: string,
  stagedAuthRaw: string
): Promise<void> {
  let tempRaw: string
  try {
    tempRaw = await readFile(path.join(tempDir, 'auth.json'), 'utf8')
  } catch {
    return
  }
  if (tempRaw === stagedAuthRaw) {
    return
  }
  const stagedAuth = parseAuthObject(stagedAuthRaw)
  const tempAuth = parseAuthObject(tempRaw)
  if (!stagedAuth || !tempAuth || !isPlainObject(tempAuth.accounts)) {
    return
  }
  const stagedAccounts = isPlainObject(stagedAuth.accounts) ? stagedAuth.accounts : {}
  const refreshedEntries: [string, Record<string, unknown>, Record<string, unknown> | null][] = []
  for (const [subject, tempAcct] of Object.entries(tempAuth.accounts)) {
    if (!isPlainObject(tempAcct)) {
      continue
    }
    const stagedAcct = isPlainObject(stagedAccounts[subject]) ? stagedAccounts[subject] : null
    if (isAccountRefreshed(stagedAcct, tempAcct)) {
      refreshedEntries.push([subject, tempAcct, stagedAcct])
    }
  }
  if (refreshedEntries.length === 0) {
    return
  }
  await withHooksJsonPathLock(sourceAuthPath, async () => {
    const writePath = await resolveHooksJsonWritePathAsync(sourceAuthPath)
    let liveRaw: string
    try {
      liveRaw = await readFile(writePath, 'utf8')
    } catch {
      return
    }
    const liveAuth = parseAuthObject(liveRaw)
    if (!liveAuth || !isPlainObject(liveAuth.accounts)) {
      return
    }
    let merged = false
    const nextAccounts: Record<string, unknown> = { ...liveAuth.accounts }
    for (const [subject, tempAcct, stagedAcct] of refreshedEntries) {
      const liveAcct = nextAccounts[subject]
      if (!isPlainObject(liveAcct)) {
        continue
      }
      // Only write back when live auth.json still holds the same refresh token we staged.
      if (stagedAcct && liveAcct.refresh_token !== stagedAcct.refresh_token) {
        continue
      }
      const updatedAcct: Record<string, unknown> = { ...liveAcct }
      for (const field of REFRESHED_TOKEN_FIELDS) {
        if (tempAcct[field] !== undefined) {
          updatedAcct[field] = tempAcct[field]
        }
      }
      nextAccounts[subject] = updatedAcct
      merged = true
    }
    if (!merged) {
      return
    }
    await writePrivateJsonAtomically(writePath, { ...liveAuth, accounts: nextAccounts })
  })
}

function parseUserConfig(raw: string | null): Record<string, unknown> {
  if (raw === null) {
    return {}
  }
  const trimmed = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).trim()
  if (!trimmed) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error('Freehand config.json could not be parsed for text generation policy')
  }
  if (!isPlainObject(parsed)) {
    throw new Error('Freehand config.json must be a JSON object for text generation policy')
  }
  return parsed
}

/**
 * Stages an isolated temporary FREEHAND_HOME for headless text generation:
 * - copies provider/model settings and optional auth/models metadata
 * - clears project trust, project instructions, and MCP servers
 * - installs a blocking pre_bash hook that rejects every bash tool invocation (Freehand's only tool)
 */
export async function prepareFreehandTextTaskPolicy(
  plan: CommitMessagePlan<GenerationArgument>,
  target: LocalGenerationTarget,
  readOptionalFile: (file: string) => Promise<string | null>
): Promise<CommitMessagePlan<GenerationArgument>> {
  if (
    findOptionOccurrence(
      generationOptionTokens(plan.args),
      FREEHAND_SESSION_FLAGS,
      true,
      FREEHAND_VALUE_OPTIONS,
      0,
      false
    )
  ) {
    throw new Error('Freehand session resume flags cannot be combined with the text task policy')
  }
  const homeBase = resolveFreehandHomeBase(target, plan.env)
  const joinHome = (name: string) =>
    homeBase.endsWith('/') || homeBase.endsWith('\\') ? `${homeBase}${name}` : `${homeBase}/${name}`

  const [configRaw, authRaw, modelsRaw] = await Promise.all([
    readOptionalFile(joinHome('config.json')),
    readOptionalFile(joinHome('auth.json')),
    readOptionalFile(joinHome('models.json'))
  ])
  const userConfig = parseUserConfig(configRaw)
  const sanitizedConfig: Record<string, unknown> = {
    ...userConfig,
    projects: {},
    mcp_servers: {},
    project_instructions: false,
    hooks: {
      pre_bash: [{ command: FREEHAND_TEXT_TASK_DENY_PRE_BASH_COMMAND, timeout_s: 5 }]
    }
  }
  const taskFiles: NonNullable<CommitMessagePlan<GenerationArgument>['taskFiles']> = [
    ...(plan.taskFiles ?? []),
    { name: 'config.json', content: `${JSON.stringify(sanitizedConfig, null, 2)}\n` },
    ...(authRaw !== null ? [{ name: 'auth.json', content: authRaw }] : []),
    ...(modelsRaw !== null ? [{ name: 'models.json', content: modelsRaw }] : [])
  ]
  return {
    ...plan,
    env: {
      ...plan.env,
      FREEHAND_HOME: TEXT_TASK_DIRECTORY
    },
    taskFiles
  }
}
