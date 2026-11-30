import {
  hasTerminalHistoryRecoveryProtection,
  hasTerminalHistoryRecoveryProtectionAsync
} from '../storage/terminal-history-recovery-quarantine'
import {
  readTerminalHistoryMeta,
  readTerminalHistoryMetaAsync
} from '../storage/terminal-history-metadata'

export type RestorableHistoryProbe =
  | { status: 'none' }
  | { status: 'restorable'; sessionId: string }
  | { status: 'unreadable'; sessionId: string }

export function probeRestorableTerminalHistory(
  basePath: string,
  sessionId: string
): RestorableHistoryProbe {
  if (hasTerminalHistoryRecoveryProtection(basePath, sessionId)) {
    return { status: 'unreadable', sessionId }
  }
  const metaRead = readTerminalHistoryMeta(basePath, sessionId)
  if (metaRead.status === 'unreadable') {
    return { status: 'unreadable', sessionId }
  }
  if (metaRead.status === 'missing' || metaRead.meta.endedAt !== null) {
    return { status: 'none' }
  }
  return { status: 'restorable', sessionId }
}

export async function probeRestorableTerminalHistoryAsync(
  basePath: string,
  sessionId: string
): Promise<RestorableHistoryProbe> {
  if (await hasTerminalHistoryRecoveryProtectionAsync(basePath, sessionId)) {
    return { status: 'unreadable', sessionId }
  }
  const metaRead = await readTerminalHistoryMetaAsync(basePath, sessionId)
  if (metaRead.status === 'unreadable') {
    return { status: 'unreadable', sessionId }
  }
  if (metaRead.status === 'missing' || metaRead.meta.endedAt !== null) {
    return { status: 'none' }
  }
  return { status: 'restorable', sessionId }
}
