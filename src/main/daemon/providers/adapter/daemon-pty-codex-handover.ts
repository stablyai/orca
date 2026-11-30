import { DaemonPtyPreservedHostLoss } from './daemon-pty-preserved-host-loss'
import { CODEX_IDLE_HANDOVER_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  isCodexSessionHandoverResult,
  type CodexSessionHandoverRequest,
  type CodexSessionHandoverResult
} from '../../protocol/daemon-codex-handover'

export abstract class DaemonPtyCodexHandover extends DaemonPtyPreservedHostLoss {
  async handoverIdleCodex(
    request: CodexSessionHandoverRequest
  ): Promise<CodexSessionHandoverResult> {
    if (this.protocolVersion < CODEX_IDLE_HANDOVER_PROTOCOL_VERSION) {
      return { kind: 'blocked', reason: 'unknown' }
    }
    try {
      await this.ensureConnected()
      const result = await this.client.request<unknown>('handoverIdleCodex', request, 12_000)
      return isCodexSessionHandoverResult(result) ? result : { kind: 'blocked', reason: 'unknown' }
    } catch {
      return { kind: 'blocked', reason: 'unknown' }
    }
  }
}
