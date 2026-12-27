import type { ExpectedRuntimeSource } from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { BotHomeSource } from '../core/host-bots-read'

/** Request options for `bots.session.start`, pinning the resolved runtime source when known. */
export function buildBotSideChatStartOptions(source?: BotHomeSource): SendRequestOptions {
  if (!source?.sourceId) {
    return { failWhenDisconnected: true }
  }
  const expectedRuntimeSource: ExpectedRuntimeSource = {
    sourceId: source.sourceId,
    runtimeId: source.runtimeId
  }
  return {
    failWhenDisconnected: true,
    envelope: { expectedRuntimeSource }
  }
}

/** Guards an async bot-link open against both newer published bot links and intervening navigation. */
export function createMobileBotLinkOpenGuard(
  readPublishGeneration: () => number,
  readNavigationGeneration: () => number
): () => boolean {
  const publishGeneration = readPublishGeneration()
  const navigationGeneration = readNavigationGeneration()
  return () =>
    readPublishGeneration() === publishGeneration &&
    readNavigationGeneration() === navigationGeneration
}
