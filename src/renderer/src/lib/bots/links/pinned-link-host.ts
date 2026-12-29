import type { BotItemPin } from '#shared/bot-deep-link'
import type { SharedBotHostView } from '#shared/bots/shared-with-me/shared-bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

export type PinnedLinkHostState = 'live' | 'update-needed' | 'away'

export type PinnedLinkHost =
  /** `shared`: a teammate's computer, reached only for the one agent it shares. */
  | { kind: PinnedLinkHostState; hostId: ExecutionHostId; shared: boolean }
  | { kind: 'unpaired' }
  /** This computer couldn't say which one it is, so the link may be its own. */
  | { kind: 'unknown' }

/** How this Orca reaches the one computer a link is pinned to; never any other computer. */
export function pinnedLinkHost(
  { botId, pin }: { botId: string; pin: BotItemPin },
  known: {
    localFingerprint: string | undefined
    /** A browser's one server, which answers there as the local runtime. */
    webServerId: string | null
    environments: readonly { id: string; peerFingerprint?: string }[]
    sharedHosts: readonly Pick<SharedBotHostView, 'environmentId' | 'botId' | 'hostFingerprint'>[]
    stateOf: (hostId: ExecutionHostId) => PinnedLinkHostState
  }
): PinnedLinkHost {
  if (known.localFingerprint === pin.host) {
    const hostId = known.webServerId
      ? toRuntimeExecutionHostId(known.webServerId)
      : LOCAL_EXECUTION_HOST_ID
    return { kind: known.stateOf(hostId), hostId, shared: false }
  }
  const ways = [
    ...known.environments
      .filter((environment) => environment.peerFingerprint === pin.host)
      .map(({ id }) => ({ hostId: toRuntimeExecutionHostId(id), shared: false })),
    ...known.sharedHosts
      .filter((shared) => shared.hostFingerprint === pin.host && shared.botId === botId)
      .map((shared) => ({ hostId: toRuntimeExecutionHostId(shared.environmentId), shared: true }))
  ].map((way) => ({ ...way, kind: known.stateOf(way.hostId) }))
  return (
    ways.find(({ kind }) => kind === 'live') ??
    ways.find(({ kind }) => kind === 'update-needed') ??
    ways[0] ?? { kind: known.localFingerprint ? 'unpaired' : 'unknown' }
  )
}
