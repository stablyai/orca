import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { isCodexSkillsListUnsupported, requestCodexSkillReport } from './codex-skill-list'

type CodexSkillReportDeps = {
  connection: Pick<CodexAppServerConnection, 'request' | 'skillGeneration'>
  cwd: string
  sessionId: string
  /** Drop late answers from superseded children. */
  isCurrent: () => boolean
  publish: () => void
  timeoutMs?: number
  logger?: StructuredAgentSessionLogger
}

/** Undefined until skills/list succeeds; clients retain their folder scan meanwhile. */
export class CodexSkillReport {
  private commands: AgentSessionSlashCommand[] | undefined
  private inFlight?: Promise<number>
  private deliveredGeneration = 0
  private loaded = -1
  private failed = -1
  private retryIncomplete = false
  private unsupported = false

  constructor(private readonly deps: CodexSkillReportDeps) {}

  /** Preserve array identity until the list changes so subscribers avoid republishing. */
  read = (): AgentSessionSlashCommand[] | undefined => this.commands

  private get generation(): number {
    return this.deps.connection.skillGeneration ?? this.deliveredGeneration
  }

  pending = (): boolean =>
    !this.unsupported && this.loaded !== this.generation && this.failed !== this.generation

  invalidate = (): void => {
    if (this.unsupported) {
      return
    }
    const wasFresh = Math.max(this.loaded, this.failed) >= this.deliveredGeneration
    this.deliveredGeneration = this.deps.connection.skillGeneration ?? this.deliveredGeneration + 1
    if (wasFresh && this.pending()) {
      this.deps.publish()
    }
  }

  /** Never send a picked path the child may have just unloaded. */
  hasSkillPath = (path: string): boolean | undefined =>
    (this.generation === 0 || this.loaded === this.generation || this.unsupported) &&
    this.commands?.some((command) => command.kind === 'skill' && command.path === path)

  pendingGeneration = (): number | undefined =>
    !this.unsupported && (this.loaded !== this.generation || this.retryIncomplete)
      ? this.generation
      : undefined

  refresh = async (): Promise<void> => {
    // Keep up with bursts while the caller waits. Further edits stay pending for the next demand.
    const deadline = performance.now() + 3_000
    do {
      if (this.pendingGeneration() === undefined || !this.deps.isCurrent()) {
        return
      }
      const generation = this.generation
      this.inFlight ??= this.list(generation)
        .then(() => generation)
        .finally(() => {
          this.inFlight = undefined
        })
      if ((await this.inFlight) === this.generation) {
        return
      }
    } while (performance.now() < deadline)
  }

  private async list(generation: number): Promise<void> {
    try {
      const { commands, incomplete } = await requestCodexSkillReport(
        this.deps.connection,
        this.deps.cwd,
        {
          forceReload: generation > 0 || this.retryIncomplete,
          ...(this.deps.timeoutMs !== undefined ? { timeoutMs: this.deps.timeoutMs } : {})
        }
      )
      if (!this.deps.isCurrent() || generation !== this.generation) {
        return
      }
      const wasPending = this.pending()
      this.retryIncomplete = incomplete && this.loaded !== generation
      this.loaded = generation
      if (JSON.stringify(commands) !== JSON.stringify(this.commands)) {
        this.commands = commands
        this.deps.publish()
      } else if (wasPending) {
        this.deps.publish()
      }
    } catch (error) {
      if (!this.deps.isCurrent() || generation !== this.generation) {
        return
      }
      const wasPending = this.pending()
      this.unsupported = isCodexSkillsListUnsupported(error)
      this.failed = generation
      if (wasPending) {
        this.deps.publish()
      }
      if (this.unsupported) {
        return
      }
      // Keep the last successful list visible. Retry on the next explicit demand.
      try {
        this.deps.logger?.warn('Codex skill list failed', {
          scope: 'codex-skill-report',
          sessionId: this.deps.sessionId,
          error
        })
      } catch {
        // Reporting must never reject an unawaited refresh.
      }
    }
  }
}
