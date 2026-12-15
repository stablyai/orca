import { app } from 'electron'
import { checkOrcaStarred } from '../github/client/fetch/orca-star'
import type { Store } from '../persistence/loading-store/store'
import type { StarNagPromptMode } from '../../shared/telemetry/star-nag-telemetry'

// Ask only after a few clean runs, so new users have seen value before a star request.
export const STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS = 3

export type AgentValueMomentPreparation =
  | { status: 'ready'; mode: StarNagPromptMode }
  // Not yet eligible; the moment stays unspent so a later clean run can ask again.
  | { status: 'waiting' }
  // Another check is running; this run was not recorded, so the caller should retry it.
  | { status: 'busy' }
  | { status: 'skipped' }

type StarNagAgentValueMomentDeps = {
  store: Store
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

  recordWithoutPrompt(): void {
    const ui = this.deps.store.getUI()
    if (!ui.starNagCompleted && !ui.starNagAgentValueMomentAppVersion) {
      this.recordCleanRunAndCheckEligible(ui.starNagCleanAgentRuns ?? 0)
    }
  }

  async prepare(): Promise<AgentValueMomentPreparation> {
    const ui = this.deps.store.getUI()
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
    if (!this.recordCleanRunAndCheckEligible(ui.starNagCleanAgentRuns ?? 0)) {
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
      if (this.deps.store.getUI().starNagCompleted) {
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
    const ui = this.deps.store.getUI()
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
    if (delivered || this.deps.store.getUI().starNagCompleted) {
      this.consumeMoment()
    }
    if (delivered) {
      this.pendingMode = null
    }
  }

  clear(): void {
    this.pendingMode = null
  }

  private recordCleanRunAndCheckEligible(runs: number): boolean {
    if (runs < STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS) {
      this.deps.store.updateUI({ starNagCleanAgentRuns: runs + 1 })
    }
    // Runs before onboarding settles still count; only the ask waits.
    return runs + 1 >= STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS
  }

  private consumeMoment(): void {
    this.deps.store.updateUI({ starNagAgentValueMomentAppVersion: app.getVersion() })
  }

  private wasConsumed(): boolean {
    return Boolean(this.deps.store.getUI().starNagAgentValueMomentAppVersion)
  }
}
