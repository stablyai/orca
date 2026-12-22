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
  type SetupConnector
} from './connector-setup-open'
import { orcaAccountChanges } from './signed-in-orca-account'

const REUSE_MS = 5 * 60_000
// A return to the window asks again about an unfinished setup at most this often.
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

/** Whether a return to the window asks again about an answer on screen. */
export const asksOnReturn = (
  answer: ConnectionAnswer | null,
  connector?: SetupConnector
): boolean =>
  answer !== null &&
  ((connector !== undefined && isConnectorSetupRecent(connector)) ||
    (answer.setup === 'unfinished' && Date.now() - answer.at >= RETURN_MS))
