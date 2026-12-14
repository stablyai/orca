import type { DingTalkFailure } from './dingtalk-http'

export class DingTalkDiagnostics {
  private readonly counts = {
    auth_error: 0,
    rate_limit: 0,
    rejected: 0,
    unavailable: 0,
    invalid_frame: 0,
    duplicate: 0,
    reconnect: 0,
    delivery_failed: 0
  }

  record(kind: DingTalkFailure | keyof DingTalkDiagnostics['counts']): void {
    if (Object.hasOwn(this.counts, kind)) {
      this.counts[kind]++
    }
  }

  export(): string {
    return JSON.stringify({ connector: 'dingtalk', version: 1, counters: this.counts }, null, 2)
  }
}
