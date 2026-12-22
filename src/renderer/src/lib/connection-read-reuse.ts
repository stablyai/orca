// The one rule for when a bot's connection information, read from Orca Cloud, is shown again without
// asking. Its callers hand it only finished, healthy answers; those are good for five minutes, unless
// something changed since they were asked or a setup is or was open.
import type { BotChangeKind } from '../../../shared/bots/bot-change-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { onBotsChanged } from './bots-changed-window-event'
import { connectorSetupChanges, isAnyConnectorSetupOpen } from './connector-setup-open'
import { orcaAccountChanges } from './signed-in-orca-account'

const REUSE_MS = 5 * 60_000

/** What held when a read was asked. */
export type ConnectionReadStamp = {
  readonly hostId: ExecutionHostId
  readonly at: number
  readonly changes: number
  readonly setups: number
}

/** `kinds`: the host notices that can mean these reads changed. `onChange`: for reads on screen. */
export function createConnectionReadReuse(
  kinds: readonly BotChangeKind[],
  onChange?: (hostId: ExecutionHostId) => void
) {
  const changesByHost = new Map<ExecutionHostId, number>()
  let watching = false

  const changed = (hostId: ExecutionHostId): void => {
    changesByHost.set(hostId, (changesByHost.get(hostId) ?? 0) + 1)
    onChange?.(hostId)
  }

  // A paired server keeps its own account, and tells of its changes itself.
  const changesOf = (hostId: ExecutionHostId): number =>
    (changesByHost.get(hostId) ?? 0) +
    (hostId === LOCAL_EXECUTION_HOST_ID ? orcaAccountChanges() : 0)

  /** Taken before asking, so a change while the read is out still counts. */
  const stamp = (hostId: ExecutionHostId): ConnectionReadStamp => {
    if (!watching) {
      watching = true
      onBotsChanged(changed, undefined, { kinds })
    }
    return {
      hostId,
      at: Date.now(),
      changes: changesOf(hostId),
      setups: connectorSetupChanges()
    }
  }

  /** Whether nothing changed since, so a read still out can be joined. */
  const isCurrent = (read: ConnectionReadStamp): boolean => read.changes === changesOf(read.hostId)

  /** How much longer a healthy answer is shown without asking; 0 once it must be asked again. */
  const reusableFor = (read: ConnectionReadStamp | null | undefined): number => {
    if (
      !read ||
      isAnyConnectorSetupOpen() ||
      read.setups !== connectorSetupChanges() ||
      !isCurrent(read)
    ) {
      return 0
    }
    const age = Date.now() - read.at
    // A clock set back must not stretch it.
    return age >= 0 ? Math.max(0, REUSE_MS - age) : 0
  }

  return { changed, stamp, isCurrent, reusableFor }
}

/** The bot's Slack app and the host account's GitHub, Linear, Discord and linked accounts. */
export const connectorReads = createConnectionReadReuse(['settings', 'bot'])
