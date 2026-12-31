import type { MobileSessionTab } from '../../../session/tabs/mobile-session-tabs'
import { reconnectedAfterLostReply } from '../../../transport/rpc/lost-reply'
import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'

// The computer gives a new tab ten seconds to appear.
const LOOK_FOR_MS = 12_000
const LOOK_EVERY_MS = 500

/**
 * A create whose reply was lost with the connection may still have been made, and asking again could
 * make a second one. Finds it in the computer's list; null when none turns up, or more than one did.
 */
export async function findLostCreatedTerminal(
  scope: MobileSessionTerminalCreateScope,
  lost: {
    error: unknown
    sentAt: number
    openBefore: ReadonlySet<string>
    isCurrent: () => boolean
  }
): Promise<MobileSessionTab | null> {
  const { client } = scope.connection
  if (!client || !(await reconnectedAfterLostReply(client, lost.error, lost.sentAt))) {
    return null
  }
  const until = Date.now() + LOOK_FOR_MS
  while (lost.isCurrent() && Date.now() < until) {
    await scope.tabReconciliation.fetchSessionTabs()
    const made = scope.tabState.sessionTabsRef.current.filter(
      (tab) => tab.type === 'terminal' && !lost.openBefore.has(tab.id)
    )
    if (made.length > 0) {
      return made.length === 1 ? made[0] : null
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS))
  }
  return null
}
