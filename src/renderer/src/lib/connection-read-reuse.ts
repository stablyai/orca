// The one rule for when a bot's connection information, read from Orca Cloud, is shown again without
// asking: for five minutes, unless a setup is unfinished or broken, was started lately, or something
// changed since the answer was asked for.
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { onBotsChanged } from './bots-changed-window-event'
import {
  CONNECTOR_SETUP_RECENT_MS,
  isConnectorSetupRecent,
  lastConnectorSetup,
  type SetupConnector
} from './connector-setup-open'
import { orcaAccountChanges } from './signed-in-orca-account'

const REUSE_MS = 5 * 60_000
const RETURN_MS = 60_000

/** What an answer says of its connector. `none`: nothing set up, and no bot expects it. */
export type ConnectionSetup = 'done' | 'none' | 'unfinished'

/** What held when a read was asked. */
export type ConnectionReadStamp = {
  readonly hostId: ExecutionHostId
  readonly at: number
  readonly changes: number
}

export type ConnectionAnswer = ConnectionReadStamp & { readonly setup: ConnectionSetup }

const lastChange = new Map<ExecutionHostId, { count: number; at: number }>()
let watching = false

// A paired server keeps its own account, and tells of its changes itself.
const changesOf = (hostId: ExecutionHostId): number =>
  (lastChange.get(hostId)?.count ?? 0) +
  (hostId === LOCAL_EXECUTION_HOST_ID ? orcaAccountChanges() : 0)

/** Taken before asking, so a change while the read is out still counts. */
export function connectionReadStamp(hostId: ExecutionHostId): ConnectionReadStamp {
  if (!watching) {
    watching = true
    onBotsChanged(
      (changed) =>
        lastChange.set(changed, {
          count: (lastChange.get(changed)?.count ?? 0) + 1,
          at: Date.now()
        }),
      undefined,
      { kinds: ['settings', 'bot'] }
    )
  }
  return { hostId, at: Date.now(), changes: changesOf(hostId) }
}

/** Whether nothing changed since, so a read still out can be joined. */
export const isConnectionReadCurrent = (read: ConnectionReadStamp): boolean =>
  read.changes === changesOf(read.hostId)

/** Whether an answer is shown again without asking. */
export function isConnectionAnswerKept(
  answer: ConnectionAnswer | null,
  connector?: SetupConnector
): boolean {
  if (
    !answer ||
    answer.setup === 'unfinished' ||
    !isConnectionReadCurrent(answer) ||
    isConnectorSetupRecent(connector)
  ) {
    return false
  }
  if (answer.setup === 'none') {
    // The bot, the command line or another window may have started one: its host told of a change.
    const at = lastChange.get(answer.hostId)?.at
    if (
      isConnectorSetupRecent() ||
      (at !== undefined && Date.now() - at < CONNECTOR_SETUP_RECENT_MS)
    ) {
      return false
    }
  }
  const age = Date.now() - answer.at
  // A clock set back must not stretch it.
  return age >= 0 && age < REUSE_MS
}

type OnScreen = { answer: ConnectionAnswer; connector?: SetupConnector; ask: () => void }

const onScreen = new Set<() => OnScreen | null>()
let lastReturnAsk = -Infinity

// However many connectors are on screen, returns ask once a minute in all: first the one set up
// lately, then the one asked longest ago of those no longer kept. The first return after a setup asks at once.
function askOnReturn(): void {
  const now = Date.now()
  const shown = Array.from(onScreen).flatMap((read) => read() ?? [])
  const isRecent = ({ connector }: OnScreen): boolean =>
    connector !== undefined && isConnectorSetupRecent(connector)
  const sinceSetup = shown.filter(
    (entry) => isRecent(entry) && entry.answer.at < lastConnectorSetup(entry.connector)
  )
  const [next] = shown
    .filter(({ answer, connector }) => !isConnectionAnswerKept(answer, connector))
    .sort((a, b) => Number(isRecent(b)) - Number(isRecent(a)) || a.answer.at - b.answer.at)
  const due = next && now - Math.max(lastReturnAsk, next.answer.at) >= RETURN_MS ? [next] : []
  const asks = sinceSetup.length > 0 ? sinceSetup : due
  if (asks.length > 0) {
    lastReturnAsk = now
    asks.forEach(({ ask }) => ask())
  }
}

/** Has returns to the window ask again about the answer `read` shows, if it needs that. */
export function followWindowReturns(read: () => OnScreen | null): () => void {
  if (onScreen.size === 0) {
    window.addEventListener('focus', askOnReturn)
  }
  onScreen.add(read)
  return () => {
    onScreen.delete(read)
    if (onScreen.size === 0) {
      window.removeEventListener('focus', askOnReturn)
    }
  }
}
