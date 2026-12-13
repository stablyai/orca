import type {
  KeptGuidePair,
  RelayGuidePair,
  RelayGuideWrite,
  ProviderRelayOutstandingRequest
} from '../protocol/daemon-provider-relay-protocol'
import { rpcId } from './provider-relay-pending-line-gate'
import type { ProviderRelayStream } from './provider-relay-attachment'

export class RelayGuidance {
  constructor(private readonly awaited: ReadonlyMap<string, ProviderRelayOutstandingRequest>) {}
  private attachment?: string
  attach(stream: ProviderRelayStream) {
    const reader = (stream.guideReader === 1 && stream.attachmentId) || undefined
    if (this.guidePair && !reader) {
      throw new Error('This relay requires a guide-aware reader')
    }
    this.attachment = reader
  }
  write(guide?: RelayGuideWrite) {
    if (!guide) {
      return
    }
    const { guidePair, guideAttachment } = guide
    if (!guideAttachment || guideAttachment !== this.attachment) {
      throw new Error('Guide attachment changed')
    }
    if (guidePair) {
      this.claimGuide(guidePair)
    }
  }
  guidePair?: KeptGuidePair

  claimGuide({ sessionId, p, g, clientMessageId }: RelayGuidePair): void {
    const primary = this.awaited.get(rpcId(p) ?? '')
    if (
      typeof clientMessageId !== 'string' ||
      !clientMessageId ||
      !Number.isSafeInteger(p) ||
      !Number.isSafeInteger(g) ||
      g <= p ||
      primary?.method !== 'session/prompt' ||
      primary.sessionId !== sessionId ||
      (this.guidePair && this.guidePair.gAnswerSeq === undefined)
    ) {
      throw new Error('Stale guide request')
    }
    this.guidePair = { sessionId, p, g, clientMessageId }
  }

  answer(key: string, seq: number) {
    const pair = this.guidePair
    if (pair) {
      if (key === rpcId(pair.p)) {
        pair.pAnswerSeq ??= seq
      }
      if (key === rpcId(pair.g)) {
        pair.gAnswerSeq ??= seq
      }
    }
  }
}
