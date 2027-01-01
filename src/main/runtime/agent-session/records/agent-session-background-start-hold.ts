import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type {
  StructuredAgentSessionLogger,
  StructuredAgentSessionLogFields
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { BlockedWslDistro } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { chatBlockedDistro } from './agent-session-passive-read-folder'

/** `distro` is null when the check itself failed. */
export type BackgroundStartHold = { distro: string | null; state: BlockedWslDistro['state'] }

export type BackgroundStartHoldDeps = {
  store: { getRecord: (sessionId: string) => AgentSessionRecord | null }
  resolveWorkspacePath?: (workspaceId: string) => Promise<string>
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
}

/** Why work nobody asked for must not reach this chat now: it could boot a stopped distro. */
export async function readBackgroundStartHold(
  { store, resolveWorkspacePath, logger }: BackgroundStartHoldDeps,
  sessionId: string,
  scope: StructuredAgentSessionLogFields['scope']
): Promise<BackgroundStartHold | null> {
  try {
    const record = store.getRecord(sessionId)
    return record && (await chatBlockedDistro(record, resolveWorkspacePath))
  } catch (error) {
    // Unknown holds this chat only.
    logger.warn('checking the distro of a chat failed', { scope, sessionId, error })
    return { distro: null, state: 'unverifiable' }
  }
}
