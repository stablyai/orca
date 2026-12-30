import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { codexProviderChanged } from './codex-provider-refresh'

export async function codexSessionLaunchOutgrown(
  session: CodexSession | undefined,
  outdated: boolean,
  owes: () => Promise<boolean>,
  backgroundCompaction?: () => boolean,
  followProviderChanges?: () => boolean
): Promise<'pending' | boolean | undefined> {
  if (!session || session.ended) {
    return undefined
  }
  const relay = await session.connection.relay?.launchOutgrown?.(outdated, owes)
  if (relay !== undefined) {
    return relay
  }
  if (session.providerSnapshot && followProviderChanges?.()) {
    const changed = await codexProviderChanged(session.codexHome, session.providerSnapshot, owes)
    if (session.ended || !followProviderChanges()) {
      return false
    }
    if (changed === 'pending') {
      return 'pending'
    }
    if (changed) {
      session.connection.markOutdated?.()
      return true
    }
  }
  if (
    !session.readOnly &&
    session.backgroundCompactionApplied !== undefined &&
    backgroundCompaction !== undefined &&
    session.backgroundCompactionApplied !== backgroundCompaction()
  ) {
    return !(await owes())
  }
  return undefined
}
