import type { ExpectedRuntimeSource } from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { BotHomeSource } from '../core/host-bots-read'

export type MobileBotLinkSourceComputer = {
  installationId?: string
  runtimeId?: string
}

export type MobileBotLinkNavigationTracker = {
  /** Captures the pre-discovery baseline once for `linkId` so later continuations keep it. */
  notePendingLink: (linkId: number) => void
  /** Records a navigation state change; absorbs at most one Home landing from `router.dismissTo('/')`. */
  onNavigationState: (atHome: boolean) => void
  /** Guards an async open against newer published bot links and navigation since `linkId` arrived. */
  createGuard: (linkId: number | undefined, readPublishGeneration: () => number) => () => boolean
}

/** Request options for `bots.session.start`, pinning the resolved runtime source when known. */
export function buildBotSideChatStartOptions(
  source?: BotHomeSource,
  beforeSend?: () => void
): SendRequestOptions {
  const options: SendRequestOptions = {
    failWhenDisconnected: true,
    ...(beforeSend ? { beforeSend } : {})
  }
  if (!source?.sourceId) {
    return options
  }
  const expectedRuntimeSource: ExpectedRuntimeSource = {
    sourceId: source.sourceId,
    runtimeId: source.runtimeId
  }
  return {
    ...options,
    envelope: { expectedRuntimeSource }
  }
}

/** Derives the runtime source to pin for a bot link open; side chats fall back to the resolved computer's runtime. */
export function resolveMobileBotLinkSource(
  computer: MobileBotLinkSourceComputer,
  runtimeId: string | undefined,
  newSideChat: true | undefined
): BotHomeSource | undefined {
  if (runtimeId) {
    return { sourceId: computer.installationId, runtimeId }
  }
  return newSideChat && computer.runtimeId && computer.installationId
    ? { sourceId: computer.installationId, runtimeId: computer.runtimeId }
    : undefined
}

/** Tracks per-link navigation baselines from link arrival through discovery, picker, and async host RPC. */
export function createMobileBotLinkNavigationTracker(): MobileBotLinkNavigationTracker {
  let generation = 0
  let tracked: { linkId: number; generation: number; awaitingDismissToHome: boolean } | null = null

  return {
    notePendingLink(linkId: number) {
      if (tracked?.linkId === linkId) {
        return
      }
      // usePairingLinks calls router.dismissTo('/') right before publishBotLink; absorb that one Home landing.
      tracked = { linkId, generation, awaitingDismissToHome: true }
    },
    onNavigationState(atHome: boolean) {
      const previous = generation
      generation += 1
      if (tracked?.awaitingDismissToHome) {
        tracked.awaitingDismissToHome = false
        if (atHome && tracked.generation === previous) {
          tracked.generation = generation
        }
      }
    },
    createGuard(linkId: number | undefined, readPublishGeneration: () => number) {
      const publishGeneration = readPublishGeneration()
      const baseline = linkId !== undefined && tracked?.linkId === linkId ? tracked : null
      const fallbackGeneration = generation
      return () =>
        readPublishGeneration() === publishGeneration &&
        (baseline ? baseline.generation === generation : fallbackGeneration === generation)
    }
  }
}
