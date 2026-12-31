import type { ManagedDataAccountProvider } from '../../agent-accounts/managed-account-types'
import { TUI_AGENT_DISPLAY_NAMES } from '../catalog/tui-agent-display-names'

const REFUSAL_PROVIDERS = [
  'opencode',
  'devin',
  'muse'
] as const satisfies readonly ManagedDataAccountProvider[]
type RefusalProvider = (typeof REFUSAL_PROVIDERS)[number]
type RefusalReason = 'removed' | 'unreadable'

function refusalMessage(provider: RefusalProvider, reason: RefusalReason): string {
  const name = TUI_AGENT_DISPLAY_NAMES[provider]
  return reason === 'removed'
    ? `${name} account removed\nThis terminal's conversation was deleted with it.`
    : `Couldn't read the ${name} account`
}

export class DataAccountError extends Error {
  constructor(
    readonly provider: RefusalProvider,
    readonly reason: RefusalReason
  ) {
    super(refusalMessage(provider, reason))
  }
}

/** Electron and older RPC bridges carry only the message. Accept only these exact refusals. */
export function isDataAccountRefusal(message: string | undefined): boolean {
  return (
    !!message &&
    REFUSAL_PROVIDERS.some(
      (provider) =>
        message === refusalMessage(provider, 'removed') ||
        message === refusalMessage(provider, 'unreadable')
    )
  )
}

/** Spawn-env request for one managed account; the host must validate it before starting the agent. */
export const MANAGED_DATA_ACCOUNT_RESUME_ENV = 'ORCA_DATA_ACCOUNT_ID'
/** Requests the user's own store; older hosts reject it as an unknown account and fall back. */
export const SYSTEM_DATA_ACCOUNT_RESUME_ID = 'system'
export const VIBE_RESUME_FILE_ENV = 'ORCA_VIBE_RESUME_FILE'

export function managedDataProviderOf(agent?: string): ManagedDataAccountProvider | undefined {
  if (
    agent === 'mistral-vibe' ||
    agent === 'vibe' ||
    agent === 'vibe-acp' ||
    agent === 'vibe-app-server'
  ) {
    return 'mistral-vibe'
  }
  if (agent === 'opencode2') {
    return 'opencode'
  }
  return agent === 'opencode' || agent === 'devin' || agent === 'muse' ? agent : undefined
}

const OPENCODE_ACCOUNT_STORE =
  /[\\/]managed-data-accounts[\\/]opencode[\\/]([0-9a-f-]{36})[\\/]data[\\/]opencode[\\/]/i

const DEVIN_ACCOUNT_STORE =
  /[\\/]managed-data-accounts[\\/]devin[\\/]([0-9a-f-]{36})[\\/]data[\\/]devin[\\/]cli[\\/]/i

const MUSE_ACCOUNT_STORE =
  /[\\/]managed-data-accounts[\\/]muse[\\/]([0-9a-f-]{36})[\\/]data[\\/]muse[\\/]sessions[\\/]/i

/** A resume must target the store holding the row, not the currently selected account. */
export function managedDataAccountResumeEnv(session: {
  agent: string
  filePath?: string
}): Record<string, string> {
  if (session.agent === 'mistral-vibe' && session.filePath) {
    return { [VIBE_RESUME_FILE_ENV]: session.filePath }
  }
  const store =
    session.agent === 'devin'
      ? DEVIN_ACCOUNT_STORE
      : session.agent === 'muse'
        ? MUSE_ACCOUNT_STORE
        : session.agent === 'opencode' || session.agent === 'opencode2'
          ? OPENCODE_ACCOUNT_STORE
          : null
  if (!store || !session.filePath) {
    return {}
  }
  const accountId = session.filePath.match(store)?.[1] ?? SYSTEM_DATA_ACCOUNT_RESUME_ID
  return { [MANAGED_DATA_ACCOUNT_RESUME_ENV]: accountId }
}
