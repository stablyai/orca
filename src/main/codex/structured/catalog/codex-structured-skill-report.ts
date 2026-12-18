import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { isCodexSkillsListUnsupported, requestCodexSkillReport } from './codex-skill-list'

type CodexSkillReportDeps = {
  connection: Pick<CodexAppServerConnection, 'request'>
  cwd: string
  sessionId: string
  /** Drop late answers from superseded children. */
  isCurrent: () => boolean
  publish: () => void
  notifyStale?: ((sessionId: string) => void) | undefined
  timeoutMs?: number | undefined
  logger?: StructuredAgentSessionLogger | undefined
}

export function startCodexSkillReport(
  target: Pick<CodexSkillReportDeps, 'connection' | 'cwd' | 'sessionId' | 'isCurrent'>,
  publish: () => void,
  options: {
    requestTimeoutMs?: number | undefined
    logger?: StructuredAgentSessionLogger | undefined
  },
  notifyStale?: (sessionId: string) => void
): CodexSkillReport {
  const report = new CodexSkillReport({
    ...target,
    publish,
    notifyStale,
    timeoutMs: options.requestTimeoutMs,
    logger: options.logger
  })
  void report.refresh()
  return report
}

/** Undefined until skills/list succeeds; clients retain their folder scan meanwhile. */
export class CodexSkillReport {
  private commands: AgentSessionSlashCommand[] | undefined
  private stale = false
  private generation = 0
  private inFlight: { generation: number; promise: Promise<boolean> } | null = null
  private unsupported = false

  constructor(private readonly deps: CodexSkillReportDeps) {}

  /** Preserve array identity until the list changes so subscribers avoid republishing. */
  read = (): AgentSessionSlashCommand[] | undefined => this.commands

  /** Only files proven loaded in a fresh report may be sent; unsupported servers pass through. */
  hasSkillPath = (path: string): boolean | undefined =>
    this.unsupported
      ? undefined
      : !this.stale &&
        this.commands !== undefined &&
        this.commands.some((command) => command.kind === 'skill' && command.path === path)

  isStale = (): boolean => this.stale

  currentGeneration = (): number => this.generation

  isPending = (): boolean =>
    !this.unsupported && this.deps.isCurrent() && (this.stale || this.commands === undefined)

  /** Defer reload until a visible picker, command read, or picked-skill dispatch asks for it. */
  markStale = (): void => {
    if (this.unsupported || !this.deps.isCurrent()) {
      return
    }
    this.generation += 1
    this.stale = true
    this.deps.notifyStale?.(this.deps.sessionId)
  }

  refresh = (forceReload = false): Promise<void> => {
    if (this.unsupported || !this.deps.isCurrent()) {
      return Promise.resolve()
    }
    if (this.inFlight) {
      return this.inFlight.promise.then(() => undefined)
    }
    return this.runList(forceReload, this.generation).then(() => undefined)
  }

  /** Resolve stale or unpopulated commands on demand, coalescing concurrent callers. */
  ensureFresh = async (options?: { budgetMs?: number }): Promise<void> => {
    const deadline = options?.budgetMs !== undefined ? Date.now() + options.budgetMs : null
    const awaitStep = async (
      promise: Promise<boolean>
    ): Promise<{ timedOut: true } | { timedOut: false; ok: boolean }> => {
      if (deadline === null) {
        return { timedOut: false, ok: await promise }
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        return { timedOut: true }
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          promise.then((ok) => ({ timedOut: false as const, ok })),
          new Promise<{ timedOut: true }>((resolve) => {
            timer = setTimeout(() => resolve({ timedOut: true }), remaining)
          })
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    while (!this.unsupported && this.deps.isCurrent()) {
      if (this.inFlight) {
        const current = this.inFlight
        const step = await awaitStep(current.promise)
        if (step.timedOut || (!step.ok && current.generation === this.generation)) {
          return
        }
        continue
      }
      if (!this.stale && this.commands !== undefined) {
        return
      }
      if (deadline !== null && Date.now() >= deadline) {
        return
      }
      const startedGeneration = this.generation
      const step = await awaitStep(this.runList(this.stale, startedGeneration))
      if (step.timedOut || (!step.ok && startedGeneration === this.generation) || !this.stale) {
        return
      }
    }
  }

  private runList(forceReload: boolean, startedGeneration: number): Promise<boolean> {
    const promise = this.executeList(forceReload, startedGeneration).finally(() => {
      if (this.inFlight?.promise === promise) {
        this.inFlight = null
      }
    })
    this.inFlight = { generation: startedGeneration, promise }
    return promise
  }

  private async executeList(forceReload: boolean, startedGeneration: number): Promise<boolean> {
    try {
      const commands = await requestCodexSkillReport(this.deps.connection, this.deps.cwd, {
        forceReload,
        ...(this.deps.timeoutMs !== undefined ? { timeoutMs: this.deps.timeoutMs } : {})
      })
      if (!this.deps.isCurrent()) {
        return false
      }
      if (this.generation === startedGeneration) {
        this.stale = false
      }
      if (JSON.stringify(commands) !== JSON.stringify(this.commands)) {
        this.commands = commands
        this.deps.publish()
      }
      return true
    } catch (error) {
      if (isCodexSkillsListUnsupported(error)) {
        this.unsupported = true
        this.stale = false
        return false
      }
      // Keep the last successful list and stale flag so later demand can retry.
      try {
        this.deps.logger?.warn('Codex skill list failed', {
          scope: 'codex-skill-report',
          sessionId: this.deps.sessionId,
          error
        })
      } catch {
        // Reporting must never reject an unawaited refresh.
      }
      return false
    }
  }
}
