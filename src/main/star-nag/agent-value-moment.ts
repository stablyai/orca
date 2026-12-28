import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { checkOrcaStarred } from '../github/client/fetch/orca-star'
import type { Store } from '../persistence/loading-store/store'
import type { StarNagPromptMode } from '../../shared/telemetry/star-nag-telemetry'
import { STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS } from '../../shared/feature-education/star-nag/star-nag-threshold'

export type AgentValueMomentPreparation =
  | { status: 'ready'; mode: StarNagPromptMode }
  // Not yet eligible; the moment stays unspent so a later clean run can ask again.
  | { status: 'waiting' }
  // Another check is running; this run was not recorded, so the caller should retry it.
  | { status: 'busy' }
  | { status: 'skipped' }

type StarNagAgentValueMomentDeps = {
  store: Store
  onRunLimitReached: () => void
  isEvaluating: () => boolean
  setEvaluating: (value: boolean) => void
  isPromptVisible: () => boolean
  isCooldownActive: (deferredUntil: number | null | undefined) => boolean
  markCompleted: () => void
  trackAlreadyStarredSuppressed: () => void
  broadcastShow: (mode: StarNagPromptMode) => boolean
}

export class StarNagAgentValueMoment {
  private readonly deps: StarNagAgentValueMomentDeps
  private pendingMode: StarNagPromptMode | null = null

  constructor(deps: StarNagAgentValueMomentDeps) {
    this.deps = deps
  }

  needsMoreRuns(): boolean {
    const ui = this.deps.store.parts.preferences.getOnboardingProgress()
    return (
      !ui.starNagCompleted &&
      !ui.starNagAgentValueMomentAppVersion &&
      (ui.starNagCleanAgentRuns ?? 0) < STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS
    )
  }

  recordWithoutPrompt(count: number): void {
    const ui = this.deps.store.parts.preferences.getOnboardingProgress()
    if (!ui.starNagCompleted && !ui.starNagAgentValueMomentAppVersion) {
      this.recordCleanRunAndCheckEligible(ui.starNagCleanAgentRuns ?? 0, count)
    }
  }

  async prepare(count: number): Promise<AgentValueMomentPreparation> {
    const ui = this.deps.store.parts.preferences.getOnboardingProgress()
    if (ui.starNagAgentValueMomentAppVersion) {
      return { status: 'skipped' }
    }
    if (this.deps.isEvaluating()) {
      return { status: 'busy' }
    }
    if (ui.starNagCompleted) {
      this.consumeMoment()
      return { status: 'skipped' }
    }
    if (!this.recordCleanRunAndCheckEligible(ui.starNagCleanAgentRuns ?? 0, count)) {
      return { status: 'waiting' }
    }
    // Settlement only changes at launch. Stop observing this session without spending the ask.
    if (ui.onboardingSettled === false) {
      return { status: 'skipped' }
    }
    if (this.deps.isCooldownActive(ui.starNagDeferredUntil) || this.deps.isPromptVisible()) {
      // Existing prompts and cooldowns also spend the one-time completion ask.
      this.consumeMoment()
      return { status: 'skipped' }
    }
    this.deps.setEvaluating(true)
    try {
      const starred = await checkOrcaStarred()
      if (this.deps.store.parts.preferences.getOnboardingProgress().starNagCompleted) {
        this.consumeMoment()
        return { status: 'skipped' }
      }
      if (starred === null) {
        this.pendingMode = 'web'
        return { status: 'ready', mode: 'web' }
      }
      if (starred) {
        this.deps.trackAlreadyStarredSuppressed()
        this.deps.markCompleted()
        this.consumeMoment()
        return { status: 'skipped' }
      }
      this.pendingMode = 'gh'
      return { status: 'ready', mode: 'gh' }
    } finally {
      this.deps.setEvaluating(false)
    }
  }

  showPrepared(): void {
    const mode = this.pendingMode
    if (!mode || this.wasConsumed()) {
      return
    }
    const ui = this.deps.store.parts.preferences.getOnboardingProgress()
    if (
      ui.starNagCompleted ||
      this.deps.isCooldownActive(ui.starNagDeferredUntil) ||
      this.deps.isPromptVisible() ||
      this.deps.isEvaluating()
    ) {
      // A prepared moment can go stale while eligibility is being checked.
      this.consumeMoment()
      this.pendingMode = null
      return
    }
    const delivered = this.deps.broadcastShow(mode)
    if (delivered || this.deps.store.parts.preferences.getOnboardingProgress().starNagCompleted) {
      this.consumeMoment()
    }
    if (delivered) {
      this.pendingMode = null
    }
  }

  clear(): void {
    this.pendingMode = null
  }

  private recordCleanRunAndCheckEligible(runs: number, count: number): boolean {
    const next = Math.min(runs + count, STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS)
    if (runs < STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS) {
      this.deps.store.parts.preferences.saveStarNagCleanAgentRuns(next)
      if (next >= STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS) {
        this.deps.onRunLimitReached()
      }
    }
    // Runs before onboarding settles still count; only the ask waits.
    return next >= STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS
  }

  private consumeMoment(): void {
    this.deps.store.updateUI({
      starNagAgentValueMomentAppVersion: getAppEnvironment().getVersion()
    })
  }

  private wasConsumed(): boolean {
    return Boolean(
      this.deps.store.parts.preferences.getOnboardingProgress().starNagAgentValueMomentAppVersion
    )
  }
}
