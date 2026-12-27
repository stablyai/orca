import type { RunningCodexReport } from '../../../rate-limits/service/running-codex-usage'
import { CodexUsageLimits } from '../catalog/codex-usage-limits'

type RunningServer = {
  home: string
  env?: NodeJS.ProcessEnv
  startedAt: () => Promise<number | null>
}

/** Passes on the limits a chat's Codex server sends with its turns, once the chat's account is known. */
export class CodexChatUsageReports {
  private readonly limits = new CodexUsageLimits()
  private server: RunningServer | undefined
  private startedAt: Promise<number | null> | undefined

  constructor(
    private readonly report: ((report: RunningCodexReport) => void) | undefined,
    private readonly now: () => number
  ) {}

  runsOn(server: RunningServer): void {
    this.server = server
  }

  /** `replayed`: a kept server sends again what it said before. */
  observe(method: string, params: unknown, replayed: boolean): void {
    const { server, report } = this
    if (!report || !this.limits.observe(`notification:${method}`, params) || replayed || !server) {
      return
    }
    const readAt = this.now()
    const limits = this.limits.reported
    this.startedAt ??= server.startedAt().catch(() => null)
    void this.startedAt.then((startedAt) =>
      report({
        home: server.home,
        limits,
        readAt,
        startedAt: startedAt ?? undefined,
        ...(server.env ? { env: server.env } : {})
      })
    )
  }
}
