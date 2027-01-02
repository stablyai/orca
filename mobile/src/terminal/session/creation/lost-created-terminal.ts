import { sleep } from '#shared/timers/sleep'
import type { MobileSessionTab } from '../../../session/tabs/mobile-session-tabs'
import { lostTabDeadline } from '../../../session/tabs/pending-new-tab'
import { reconnectedAfterLostReply } from '../../../transport/rpc/lost-reply'
import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'

const LOOK_EVERY_MS = 500

/**
 * A create whose reply was lost with the connection may still have been made, and asking again could
 * make a second one. Finds what the computer lists since; more than one when others opened some too.
 */
export async function findLostCreatedTerminals(
  scope: MobileSessionTerminalCreateScope,
  lost: {
    error: unknown
    sentAt: number
    openBefore: ReadonlySet<string>
    isCurrent: () => boolean
  }
): Promise<MobileSessionTab[]> {
  const { client } = scope.connection
  if (!client || !(await reconnectedAfterLostReply(client, lost.error, lost.sentAt))) {
    return []
  }
  const until = lostTabDeadline(lost.sentAt)
  while (lost.isCurrent() && Date.now() < until) {
    // A slow list can't hold the empty page up, and the stream may name the tab first.
    await Promise.race([scope.tabReconciliation.fetchSessionTabs(), sleep(until - Date.now())])
    const made = scope.tabState.sessionTabsRef.current.filter(
      (tab) => tab.type === 'terminal' && !lost.openBefore.has(tab.id)
    )
    if (made.length > 0) {
      return made
    }
    await sleep(LOOK_EVERY_MS)
  }
  return []
}
