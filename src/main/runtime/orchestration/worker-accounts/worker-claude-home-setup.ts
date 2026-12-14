import { randomBytes } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  readUserClaudeConfigDir,
  resolveClaudeDefaultHome
} from '../../../claude-accounts/profiles/claude-profile-paths'
import {
  mergeClaudeProfileState,
  selectUnattendedClaudeState
} from '../../../claude-accounts/profiles/setup/claude-profile-state'
import {
  CLAUDE_PROFILE_HISTORY_DIRS,
  mergeClaudeProfileDirectory
} from '../../../claude-accounts/profiles/setup/claude-profile-history'
import {
  createClaudeProfileReport,
  runClaudeProfileSurface
} from '../../../claude-accounts/profiles/claude-profile-report'
import { updateClaudeGlobalConfig } from '../../../claude/configuration/claude-folder-trust-file'
import { claudeGlobalConfigFile } from '../../../mcp-servers/agent-configs/agent-mcp-config-locations'

/** A coordinator's Claude home on this host starts past Claude's first-run screens: its workers
 *  run unattended, so a theme picker nobody answers would keep them from ever starting. */
export async function prepareWorkerClaudeHome(home: string): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 })
  await shareWorkerClaudeHistory(home)
  try {
    const context = { homeDir: homedir(), env: process.env, platform: process.platform }
    const source = await claudeGlobalConfigFile(context, readUserClaudeConfigDir(process.env))
    const shared = selectUnattendedClaudeState(await readClaudeState(source))
    const deviceId = randomBytes(32).toString('hex')
    await seedConfigFile(await claudeGlobalConfigFile(context, home), (config) =>
      withStartupNoticesAnswered(mergeClaudeProfileState(config, shared), deviceId)
    )
    // Claude 2.1.x moves the legacy bypass acceptance here; seeding it skips that migration.
    await seedConfigFile(join(home, 'settings.json'), (config) => ({
      ...config,
      skipDangerousModePermissionPrompt: true
    }))
  } catch {
    console.warn(
      '[orchestration] could not seed a worker Claude home; Claude may show first-run screens'
    )
  }
}

/** Transcripts live in this host's Claude store, where a move restores them and archiving reads them. */
async function shareWorkerClaudeHistory(home: string): Promise<void> {
  const store = resolveClaudeDefaultHome(homedir(), readUserClaudeConfigDir(process.env))
  await mkdir(store, { recursive: true, mode: 0o700 })
  const report = createClaudeProfileReport()
  for (const name of CLAUDE_PROFILE_HISTORY_DIRS) {
    await runClaudeProfileSurface(report, name, () =>
      mergeClaudeProfileDirectory(home, store, name, process.platform, report)
    )
  }
}

async function seedConfigFile(
  target: string,
  seed: (config: Record<string, unknown>) => Record<string, unknown>
): Promise<void> {
  // Creates a missing config, but never replaces one Claude wrote meanwhile: that one gets the state merged in.
  await updateClaudeGlobalConfig(
    target,
    (current) => {
      const config = seed(current)
      return JSON.stringify(config) === JSON.stringify(current)
        ? { kind: 'unchanged' }
        : { kind: 'changed', config }
    },
    { createMissing: true }
  )
}

/**
 * Claude 2.1.x shows a one-time notice ("Autocompact now defaults to 400k tokens") as a menu over
 * its composer until `lowerAutoWindowAskedOf` lists who saw it: the login's account UUID, else
 * this config's `userID`. A lent login has no account record here, so its `userID` is listed
 * (made now when Claude has not made one yet). No compaction setting is written.
 */
export function withStartupNoticesAnswered(
  config: Record<string, unknown>,
  newDeviceId: string
): Record<string, unknown> {
  const userID = typeof config.userID === 'string' && config.userID ? config.userID : newDeviceId
  const account = config.oauthAccount
  const accountUuid =
    typeof account === 'object' && account !== null && 'accountUuid' in account
      ? account.accountUuid
      : undefined
  const asked = Array.isArray(config.lowerAutoWindowAskedOf) ? config.lowerAutoWindowAskedOf : []
  const seen = [userID, ...(typeof accountUuid === 'string' ? [accountUuid] : [])]
  return {
    ...config,
    userID,
    lowerAutoWindowAskedOf: [...asked, ...seen.filter((id) => !asked.includes(id))]
  }
}

async function readClaudeState(file: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'))
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : {}
  } catch {
    return {}
  }
}
