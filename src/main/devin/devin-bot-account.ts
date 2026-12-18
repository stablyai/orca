import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isLegacyAgentSessionAccountHome,
  type LegacyAgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForLocalPlatform } from '../../shared/file-access/cross-platform-path'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { validateDevinCredentials } from '../managed-data-accounts/credential-capture'
import {
  getManagedDataAccountService,
  type ManagedDataAccountService
} from '../managed-data-accounts/service'

export async function requireDevinBotHome(
  id: string,
  wslDistro?: string | null,
  service: ManagedDataAccountService = getManagedDataAccountService(),
  platform: NodeJS.Platform = process.platform
): Promise<LegacyAgentSessionAccountHome> {
  if (wslDistro) {
    throw new Error('A saved Devin bot account requires a chat on its host.')
  }
  try {
    const state = service.list('devin')
    const account = state.accounts.find((entry) => entry.id.toLowerCase() === id.toLowerCase())
    if (!account || account.signedOutAt !== undefined) {
      throw new Error('Unavailable profile')
    }
    const path = service.environmentForAccount('devin', account.id, state).XDG_DATA_HOME
    const directory = join(path, 'devin')
    if (!(await lstat(path)).isDirectory() || !(await lstat(directory)).isDirectory()) {
      throw new Error('Invalid profile directory')
    }
    const file = join(directory, 'credentials.toml')
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) {
      throw new Error('Invalid Devin credential file.')
    }
    validateDevinCredentials(await readFile(file, 'utf8'))
    return { variable: platform === 'win32' ? 'APPDATA' : 'XDG_DATA_HOME', path }
  } catch {
    throw new Error(
      'The bot’s saved Devin account is unavailable. Sign in again or choose another saved account.'
    )
  }
}

export function matchesDevinBotHome(
  required: LegacyAgentSessionAccountHome,
  current: AgentSessionRecord['accountHome']
): boolean {
  if (!isLegacyAgentSessionAccountHome(current) || current.variable !== required.variable) {
    return false
  }
  return required.variable === 'APPDATA'
    ? normalizeRuntimePathForLocalPlatform(required.path, 'win32') ===
        normalizeRuntimePathForLocalPlatform(current.path, 'win32')
    : required.path === current.path
}

export async function assertDevinBotAccount(
  id: string | undefined,
  record: Pick<AgentSessionRecord, 'accountHome' | 'location'>,
  service?: ManagedDataAccountService
): Promise<void> {
  if (id === undefined) {
    return
  }
  const required = await requireDevinBotHome(id, record.location.wslDistro, service)
  if (!matchesDevinBotHome(required, record.accountHome)) {
    throw new Error(
      'This chat belongs to a different Devin account. Start a new chat in the bot’s home.'
    )
  }
}

export function devinBotGuards(
  botOfRecord: (record: AgentSessionRecord) => { devinAccountId?: string } | null,
  prepare: (record: AgentSessionRecord) => Promise<void>
) {
  const assertSessionAccount = (record: AgentSessionRecord) => {
    const id = record.provider === 'devin' ? botOfRecord(record)?.devinAccountId : undefined
    return id === undefined ? undefined : assertDevinBotAccount(id, record)
  }
  return {
    assertSessionAccount,
    prepareSessionLaunch: (record: AgentSessionRecord) => {
      const check = assertSessionAccount(record)
      return check ? check.then(() => prepare(record)) : prepare(record)
    }
  }
}
