import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import type {
  ClaudeProfileSetupJob,
  ClaudeProfileSetupTurn,
  runClaudeProfileSetupInWorker
} from '../setup/claude-profile-setup-worker'
import type { ClaudeProfileSettingsPropagation } from './claude-profile-settings-propagation'
import type { ClaudeProfileSettingsResult } from './claude-profile-settings-waiters'

type Running = {
  done: Promise<ClaudeProfileSetupReport>
  settings: Promise<ClaudeProfileSettingsResult>
  /** The settings step was answered, so its read may predate a caller that joins now. */
  step: { answered: boolean }
  /** One pending read for all launchers that join after the setup step. */
  resync?: Promise<ClaudeProfileSettingsResult>
}

/**
 * One account setup worker at a time per account. Its settings step runs first in the writer
 * turn, or the live settings session takes the account, so a launch costs one worker.
 */
export class ClaudeProfileAccountSetups {
  private readonly running = new Map<string, Running>()

  constructor(
    private readonly deps: {
      settings: ClaudeProfileSettingsPropagation
      dataRoot: string
      ready: Promise<unknown>
      job: (profile: ClaudeProfileDescriptor) => Omit<ClaudeProfileSetupJob, 'claudeVersion'>
      claudeVersion: () => Promise<string | undefined>
      run: typeof runClaudeProfileSetupInWorker
    }
  ) {}

  /** Joins an in-flight setup; `settings` is always answered from a read after this call. */
  start(profile: ClaudeProfileDescriptor): Pick<Running, 'done' | 'settings'> {
    const joined = this.running.get(profile.accountId)
    if (joined) {
      // After the step read, a later read is due; a first setup's folder takes it only once set up.
      const resync = (): Promise<ClaudeProfileSettingsResult> => this.deps.settings.sync(profile)
      const settings = joined.step.answered
        ? (joined.resync ??= joined.done.then(resync, resync))
        : joined.settings
      return { done: joined.done, settings }
    }
    const settings = Promise.withResolvers<ClaudeProfileSettingsResult>()
    const step = { answered: false }
    const turn: ClaudeProfileSetupTurn = {
      request: async (firstSetup, finished) => {
        const answer = await this.deps.settings.setupTurn(profile, firstSetup, finished)
        step.answered = true
        if (answer.kind === 'skip') {
          settings.resolve(answer.result)
        }
        return answer.kind
      },
      done: (report) => settings.resolve(report)
    }
    const done = this.runSetup(profile, turn).finally(() => {
      settings.resolve(null)
      this.running.delete(profile.accountId)
    })
    this.running.set(profile.accountId, { done, settings: settings.promise, step })
    return { done, settings: settings.promise }
  }

  inFlight(accountId: string): Promise<ClaudeProfileSetupReport> | undefined {
    return this.running.get(accountId)?.done
  }

  private async runSetup(
    profile: ClaudeProfileDescriptor,
    turn: ClaudeProfileSetupTurn
  ): Promise<ClaudeProfileSetupReport> {
    await this.deps.ready
    const job = this.deps.job(profile)
    const claudeVersion = job.hooks
      ? await this.deps.claudeVersion().catch(() => undefined)
      : undefined
    const report = await this.deps.run({ ...job, claudeVersion }, turn)
    if (report.outcome === 'prepared') {
      await getClaudeAgentViewService(this.deps.dataRoot).prepareProfile(profile.home)
    }
    if (report.outcome === 'refused' || report.warnings.length > 0) {
      console.warn('[claude-profile] Account setup was incomplete:', report)
    }
    return report
  }
}
