// The one rule for when a bot's connection information, read from Orca Cloud, is shown again without
// asking: for five minutes, as the same account on the same computer, unless something changed or a
// setup was open since it was asked. Slack, the account connectors and webhooks all go by it.
import type { BotChangeKind } from '../../../shared/bots/bot-change-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { onBotsChanged } from './bots-changed-window-event'
import { connectorSetupsSettled } from './connector-setup-open'
import { hostConnectorAccount, onSignedInOrcaAccountChange } from './signed-in-orca-account'

export const CONNECTION_READ_REUSE_MS = 5 * 60_000

/** What held when a read was asked. */
export type ConnectionReadStamp = {
  readonly hostId: ExecutionHostId
  readonly at: number
  readonly account: string | null
  readonly changes: number
  readonly setups: number | null
}

/** `kinds`: the host notices that can mean these reads changed. `onChange`: after each change, from
 *  a notice, this app or the account, for reads on screen. */
export function createConnectionReadReuse(
  kinds: readonly BotChangeKind[],
  onChange?: (hostId: ExecutionHostId) => void
) {
  const changesByHost = new Map<ExecutionHostId, number>()
  let watching = false

  /** Something on the host may have changed: what was read before is asked again when next shown. */
  const changed = (hostId: ExecutionHostId): void => {
    changesByHost.set(hostId, (changesByHost.get(hostId) ?? 0) + 1)
    onChange?.(hostId)
  }

  // From the first read on, so nothing is read before its changes are heard.
  const watch = (): void => {
    if (watching) {
      return
    }
    watching = true
    onBotsChanged(changed, undefined, { kinds })
    onSignedInOrcaAccountChange(() => changed(LOCAL_EXECUTION_HOST_ID))
  }

  /** Taken before asking, so a change while the read is out still counts. */
  const stamp = (hostId: ExecutionHostId): ConnectionReadStamp => {
    watch()
    return {
      hostId,
      at: Date.now(),
      account: hostConnectorAccount(hostId),
      changes: changesByHost.get(hostId) ?? 0,
      setups: connectorSetupsSettled()
    }
  }

  /** Whether a read still out will answer as of now. */
  const isCurrent = ({ hostId, account, changes, setups }: ConnectionReadStamp): boolean =>
    account === hostConnectorAccount(hostId) &&
    changes === (changesByHost.get(hostId) ?? 0) &&
    setups === connectorSetupsSettled()

  /** How much longer a good answer is shown without asking; 0 once it must be asked again. */
  const reusableFor = (read: ConnectionReadStamp | null | undefined): number => {
    if (!read || read.setups === null) {
      return 0
    }
    // A clock set back must not stretch it.
    const age = Date.now() - read.at
    return age >= 0 && isCurrent(read) ? Math.max(0, CONNECTION_READ_REUSE_MS - age) : 0
  }

  /** Calls `listener` when this window's account changes, once these reads count as changed. */
  const onAccountChange = (listener: () => void): (() => void) => {
    watch()
    return onSignedInOrcaAccountChange(listener)
  }

  return { changed, stamp, isCurrent, reusableFor, onAccountChange }
}

/** The bot's Slack app and the host account's GitHub, Linear, Discord and linked accounts. */
export const connectorReads = createConnectionReadReuse(['settings', 'bot'])

// Every call that can change what the host's connector reads answer.
const CHANGES_CONNECTIONS =
  /^bots\.(?:slack|linear|github|discord|links|connect)\.(?!(?:state|list|members|users|people|guilds)$)/

/** `answer`, after which reads from before the call, or sent while it ran, are not shown again unasked. */
export function tellConnectionChange<T>(
  hostId: ExecutionHostId,
  method: string,
  answer: Promise<T>
): Promise<T> {
  return CHANGES_CONNECTIONS.test(method)
    ? answer.finally(() => connectorReads.changed(hostId))
    : answer
}
