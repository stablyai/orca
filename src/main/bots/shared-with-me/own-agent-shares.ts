// An agent shared with its owner's own account is on that account's list for every computer signed in to
// it. The computer that runs the agent leaves the share out: the agent is there already.
import type { Bot } from '../../../shared/bot-types'
import { sharedBotHostKey, type SharedBotHostStore } from './shared-bot-host-store'

/** This computer's own agents, and its pairing key, which the cloud names with their shares. */
export type OwnAgents = {
  host: () => { bots: readonly Pick<Bot, 'id' | 'shares'>[]; hostKey: string | null }
  onKeyReady: (listener: () => void) => void
}

type ListedShare = { shareId: string; botId: string; hostKey?: string }

/** Whether this computer surely runs the share's agent. Anything missing or different: not sure. */
export function runsHere(own: OwnAgents, share: ListedShare): boolean {
  const { bots, hostKey } = own.host()
  return (
    hostKey !== null &&
    share.hostKey === hostKey &&
    bots.some(
      (bot) =>
        bot.id === share.botId && bot.shares?.some(({ shareId }) => shareId === share.shareId)
    )
  )
}

const OWN_KEY_WAIT_MS = 5_000

/** Before the kept shares are first listed: removes a copy of an agent this computer runs. With agents
 *  shared from here it waits for this computer's key; past the cap nothing is hidden until `cameLate`. */
export async function dropOwnCopies(
  store: SharedBotHostStore,
  own: OwnAgents,
  cameLate: () => void
): Promise<void> {
  const { bots, hostKey } = own.host()
  if (hostKey === null && bots.some((bot) => bot.shares?.length)) {
    const keyed = new Promise<void>((resolve) => own.onKeyReady(resolve))
    const cap = new Promise((resolve) => setTimeout(() => resolve('late'), OWN_KEY_WAIT_MS))
    if ((await Promise.race([keyed, cap])) === 'late') {
      void keyed.then(cameLate)
    }
  }
  const copies = store
    .list()
    .filter((entry) => runsHere(own, { ...entry, hostKey: sharedBotHostKey(entry) }))
  store.remove(new Set(copies.map((entry) => entry.shareId)))
}
