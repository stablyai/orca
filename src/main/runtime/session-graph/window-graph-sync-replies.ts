import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeStatus,
  type RuntimeSyncWindowGraph,
  type RuntimeSyncWindowGraphResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { createRuntimeAgentProjections } from '../construction/runtime-agent-projections'
import { warmBundledMobileWebBundle } from '../rpc/methods/mobile-delivery/bundled-mobile-web-bundle'
import type { WindowGraphAuthority } from './window-graph-authority'

export type WindowGraphSyncRepliesHost = {
  readonly authority: WindowGraphAuthority
  readonly projections: Pick<
    ReturnType<typeof createRuntimeAgentProjections>,
    'senders' | 'orchestrationReply'
  >
  getStatus(): RuntimeStatus
  launchDraftResolutions(): NonNullable<
    RuntimeSyncWindowGraphResult['nativeChatLaunchDraftResolutions']
  >
  senderReply(
    base: RuntimeSyncWindowGraph['agentSenderBase']
  ): Partial<RuntimeSyncWindowGraphResult>
}

/** Answers a window's graph with the host's status and what changed since the window last heard. */
export class WindowGraphSyncReplies {
  private readonly headlessSeq = { value: 0 }

  constructor(private readonly host: WindowGraphSyncRepliesHost) {}

  /** The returned reply throws once a newer graph or window has superseded this one. */
  build(args: {
    windowId: number
    graph: RuntimeSyncWindowGraph
    options?: { includeAgentSenders?: boolean; republishedByMain?: boolean }
    mobileSessionResyncWorktrees: ReadonlySet<string>
  }): () => RuntimeSyncWindowGraphResult | Promise<RuntimeSyncWindowGraphResult> {
    const { windowId, graph, options, mobileSessionResyncWorktrees } = args
    const { authority, projections } = this.host
    const omitSenders =
      options?.includeAgentSenders === false || windowId === HEADLESS_RUNTIME_WINDOW_ID
    return authority.publishers.buildGraphReply({
      windowId,
      republishedByMain: options?.republishedByMain,
      headlessSeq: this.headlessSeq,
      isCurrentState: () => ({
        authoritativeWindowId: authority.windowId,
        graphStatus: authority.status
      }),
      withPreparedSenders: omitSenders
        ? undefined
        : (consume) => projections.senders.withPreparedPublication(consume),
      buildPayload: () => {
        warmBundledMobileWebBundle()
        const nativeChatLaunchDraftResolutions = this.host
          .launchDraftResolutions()
          .map(({ tabId, text, createdAt }) => ({ tabId, text, createdAt }))
        return {
          ...this.host.getStatus(),
          ...(omitSenders ? {} : this.host.senderReply(graph.agentSenderBase)),
          ...projections.orchestrationReply.since(graph.agentOrchestrationBase),
          ...(nativeChatLaunchDraftResolutions.length > 0
            ? { nativeChatLaunchDraftResolutions }
            : {}),
          ...(mobileSessionResyncWorktrees.size > 0
            ? { mobileSessionResyncWorktrees: [...mobileSessionResyncWorktrees] }
            : {})
        }
      }
    })
  }
}
