import { normalizePRCheckHeadSha } from '#shared/github/checks/pr-check-head'
import type { GitHubPRMergeMethod, PRState } from '#shared/github/pull-requests/pull-request-types'
import { CODE_HOST_FAILURE_COPY } from '#shared/source-control/code-host-failure-copy'
import { classifyPrSidebarFailure } from '../mobile-pr-sidebar-state'
import { createOptimisticField, type OptimisticField } from './optimistic-write-sequence'
import type { GitHubPrMutationOutcome } from '../../github-operations/github-pr-mutation-outcome'
import {
  busyKeyEquals,
  prActionsIdentity,
  reviewerLoginKey,
  type PrActionBusyKey,
  type PrActionsEngineConfig
} from './pr-action-mutation-contract'
import { translate } from '../../../../i18n/mobile-i18n'
import * as haptics from '../../../../platform/haptics/haptics'

export type { PrActionBusyKey }

const mergeFailureMessage = (): string =>
  translate('session.prActionsEngine.mergeFailed', 'Failed to merge pull request.')

// Only zero-started preflight refusals become obsolete when checks advance; partial reruns already started runs on the old head.
const STALE_HEAD_RERUN_FAILURE_CODES = new Set<string>([
  'github.checksHeadChanged',
  'github.noFailedChecks',
  'github.noRerunnableChecks'
])

const STALE_HEAD_RERUN_FAILURE_MESSAGES = new Set<string>([
  CODE_HOST_FAILURE_COPY['github.checksHeadChanged'],
  CODE_HOST_FAILURE_COPY['github.noFailedChecks'],
  CODE_HOST_FAILURE_COPY['github.noRerunnableChecks']
])

function isHeadScopedRerunRefusal(
  outcome: Extract<GitHubPrMutationOutcome, { ok: false }>
): boolean {
  if (outcome.errorCode !== undefined) {
    return STALE_HEAD_RERUN_FAILURE_CODES.has(outcome.errorCode)
  }
  return STALE_HEAD_RERUN_FAILURE_MESSAGES.has(outcome.error)
}

export class PrActionsEngine {
  private cfg: PrActionsEngineConfig
  private identity: string
  private checksHeadSha: string | null
  private rerunErrorHeadSha: string | null = null
  busy: PrActionBusyKey | null = null
  error: string | null = null
  blocked: string | null = null

  private readonly autoMergeField: OptimisticField<boolean>
  private readonly stateField: OptimisticField<PRState>
  private readonly reviewerFields = new Map<string, OptimisticField<boolean>>()
  private reviewerReread = 0
  private reviewersAwaitingReread: (() => void)[] = []

  constructor(cfg: PrActionsEngineConfig) {
    this.cfg = cfg
    this.identity = prActionsIdentity(cfg)
    this.checksHeadSha = normalizePRCheckHeadSha(cfg.checksHeadSha) ?? null
    this.autoMergeField = createOptimisticField<boolean>(cfg.onChange)
    this.stateField = createOptimisticField<PRState>(cfg.onChange)
  }

  // Refresh hook config without recreating optimistic fields or losing in-flight guards.
  updateConfig(cfg: PrActionsEngineConfig): void {
    const nextIdentity = prActionsIdentity(cfg)
    const nextChecksHeadSha = normalizePRCheckHeadSha(cfg.checksHeadSha) ?? null
    this.cfg = cfg
    if (nextIdentity !== this.identity) {
      this.identity = nextIdentity
      this.checksHeadSha = nextChecksHeadSha
      this.resetForIdentityChange()
      return
    }
    this.checksHeadSha = nextChecksHeadSha
    if (
      this.error !== null &&
      this.rerunErrorHeadSha !== null &&
      nextChecksHeadSha !== null &&
      nextChecksHeadSha !== this.rerunErrorHeadSha
    ) {
      this.setError(null)
    }
  }

  isBusy(key: PrActionBusyKey): boolean {
    return busyKeyEquals(this.busy, key)
  }

  clearError(): void {
    this.rerunErrorHeadSha = null
    if (this.error !== null) {
      this.error = null
      this.cfg.onChange()
    }
  }

  clearBlocked(): void {
    if (this.blocked !== null) {
      this.blocked = null
      this.cfg.onChange()
    }
  }

  private reviewerField(login: string): OptimisticField<boolean> {
    const key = reviewerLoginKey(login)
    let f = this.reviewerFields.get(key)
    if (!f) {
      f = createOptimisticField<boolean>(this.cfg.onChange)
      this.reviewerFields.set(key, f)
    }
    return f
  }

  // Avoid redundant busy/error notifications that rerender the full PR panel.
  private setBusy(key: PrActionBusyKey | null): void {
    if (key === null ? this.busy === null : busyKeyEquals(this.busy, key)) {
      return
    }
    this.busy = key
    this.cfg.onChange()
  }

  // Late completions can clear only the busy state they still own. A failed response doesn't prove the host
  // kept the old state, so every attempted write then rereads; the write's outcome stays the only feedback.
  // Optimistic values stay until then, or a button takes its old words back and changes again under the next tap.
  private async finish(identity: string, key: PrActionBusyKey): Promise<void> {
    if (this.identity !== identity) {
      return
    }
    if (busyKeyEquals(this.busy, key)) {
      this.setBusy(null)
    }
    try {
      await this.cfg.refetch(key)
    } catch {
      // A failed reread keeps the shown PR and the write's own result.
    }
  }

  // A newer reviewer reread cancels the one before it, so only the newest settles every pick that waits.
  private async finishReviewer(identity: string, login: string, settle: () => void): Promise<void> {
    if (this.identity !== identity) {
      return
    }
    this.reviewersAwaitingReread.push(settle)
    const reread = ++this.reviewerReread
    await this.finish(identity, { kind: 'reviewer', login })
    if (this.identity === identity && this.reviewerReread === reread) {
      this.reviewersAwaitingReread.splice(0).forEach((settleWaiting) => settleWaiting())
    }
  }

  // A write starts: it owns the busy state, clears the last error and ticks (a reviewer pick ticks in its row, so it skips this); failures buzz in settle.
  private begin(key: PrActionBusyKey): void {
    this.setBusy(key)
    this.setError(null)
    haptics.triggerSelection()
  }

  private setError(message: string | null, rerunErrorHeadSha: string | null = null): void {
    this.rerunErrorHeadSha = message !== null ? rerunErrorHeadSha : null
    if (this.error === message) {
      return
    }
    this.error = message
    this.cfg.onChange()
  }

  private setBlocked(message: string): void {
    this.blocked = message
    this.cfg.onChange()
  }

  // Reset state when review identity changes so prior actions cannot affect another PR.
  private resetForIdentityChange(): void {
    let changed = this.busy !== null || this.error !== null || this.blocked !== null
    this.busy = null
    this.error = null
    this.rerunErrorHeadSha = null
    this.blocked = null
    changed = this.autoMergeField.reset() || changed
    changed = this.stateField.reset() || changed
    this.reviewersAwaitingReread = []
    if (this.reviewerFields.size > 0) {
      this.reviewerFields.clear()
      changed = true
    }
    if (changed) {
      this.cfg.onChange()
    }
  }

  private settle(
    identity: string,
    outcome: GitHubPrMutationOutcome,
    handlers: { onSuccess: () => void; onRevert: () => void },
    options?: { rerunHeadSha?: string | null }
  ): void {
    // A PR switched away from says nothing, the buzz included.
    if (this.identity !== identity) {
      return
    }
    if (outcome.ok) {
      handlers.onSuccess()
      return
    }
    // Both failures revert optimism; permanent failures stay blocked without encouraging retry.
    handlers.onRevert()
    if (classifyPrSidebarFailure(outcome.error) === 'blocked') {
      haptics.triggerError()
      this.setBlocked(outcome.error)
      return
    }
    const rerunHeadSha =
      options?.rerunHeadSha && isHeadScopedRerunRefusal(outcome) ? options.rerunHeadSha : null
    // Checks already advanced to a newer commit while this rerun was in flight; do not surface a stale refusal.
    if (rerunHeadSha && this.checksHeadSha && this.checksHeadSha !== rerunHeadSha) {
      return
    }
    haptics.triggerError()
    this.setError(outcome.error, rerunHeadSha)
  }

  /** `expectedHeadSha`: the PR head the user saw; the host refuses if it moved; a GitLab rebase checks just before.
   *  `onDone` runs as the host says yes, to the merge or to a queued one; the promise also waits for the reread. */
  async merge(
    method?: GitHubPRMergeMethod,
    expectedHeadSha?: string | null,
    onDone?: (queued: boolean) => void,
    expectedBaseRefName?: string | null,
    methodChosen?: boolean
  ): Promise<boolean> {
    const { cfg, identity } = this
    const { prNumber, prRepo } = cfg
    this.begin({ kind: 'merge' })
    try {
      const outcome = await cfg.mutations.mergePR({
        prNumber,
        method,
        methodChosen,
        prRepo,
        expectedHeadSha,
        expectedBaseRefName
      })
      // Landing a PR is one of the few outcomes that buzzes success.
      this.settle(identity, outcome, {
        onSuccess: () => {
          haptics.triggerSuccess()
          onDone?.(outcome.ok && outcome.queued === true)
        },
        onRevert: () => {}
      })
      return outcome.ok
    } catch (err) {
      if (this.identity === identity) {
        haptics.triggerError()
        this.setError(err instanceof Error ? err.message : mergeFailureMessage())
      }
      return false
    } finally {
      await this.finish(identity, { kind: 'merge' })
    }
  }

  async setAutoMerge(enabled: boolean, method?: GitHubPRMergeMethod): Promise<void> {
    const cfg = this.cfg
    const identity = this.identity
    const seq = this.autoMergeField.begin(enabled)
    this.begin({ kind: 'autoMerge' })
    try {
      const outcome = await cfg.mutations.setPRAutoMerge({
        prNumber: cfg.prNumber,
        enabled,
        method,
        prRepo: cfg.prRepo
      })
      this.settle(identity, outcome, {
        onSuccess: () => {},
        onRevert: () => this.autoMergeField.settleFailure(seq)
      })
    } finally {
      await this.finish(identity, { kind: 'autoMerge' })
      this.autoMergeField.settleSuccess(seq)
    }
  }

  async updateState(state: 'open' | 'closed'): Promise<void> {
    const cfg = this.cfg
    const identity = this.identity
    const seq = this.stateField.begin(state === 'closed' ? 'closed' : 'open')
    this.begin({ kind: 'state' })
    try {
      const outcome = await cfg.mutations.updatePRState({
        prNumber: cfg.prNumber,
        state,
        prRepo: cfg.prRepo
      })
      this.settle(identity, outcome, {
        onSuccess: () => {},
        onRevert: () => this.stateField.settleFailure(seq)
      })
    } finally {
      await this.finish(identity, { kind: 'state' })
      this.stateField.settleSuccess(seq)
    }
  }

  // Draft and Ready for review are one toggle on the host; only the method and target state differ.
  async setDraft(draft: boolean): Promise<void> {
    const { cfg, identity } = this
    const seq = this.stateField.begin(draft ? 'draft' : 'open')
    this.begin({ kind: 'state' })
    try {
      const args = { prNumber: cfg.prNumber, prRepo: cfg.prRepo }
      const outcome = await (draft
        ? cfg.mutations.markDraft(args)
        : cfg.mutations.markReadyForReview(args))
      this.settle(identity, outcome, {
        onSuccess: () => {},
        onRevert: () => this.stateField.settleFailure(seq)
      })
    } finally {
      await this.finish(identity, { kind: 'state' })
      this.stateField.settleSuccess(seq)
    }
  }

  async requestReviewer(login: string): Promise<void> {
    const { cfg, identity } = this
    const field = this.reviewerField(login)
    const seq = field.begin(true)
    this.setBusy({ kind: 'reviewer', login })
    this.setError(null)
    try {
      const outcome = await cfg.mutations.requestReviewers({
        prNumber: cfg.prNumber,
        reviewers: [login],
        prRepo: cfg.prRepo
      })
      this.settle(identity, outcome, {
        onSuccess: () => {},
        onRevert: () => field.settleFailure(seq)
      })
    } finally {
      await this.finishReviewer(identity, login, () => field.settleSuccess(seq))
    }
  }

  async removeReviewer(login: string): Promise<void> {
    const cfg = this.cfg
    const identity = this.identity
    const field = this.reviewerField(login)
    const seq = field.begin(false)
    this.begin({ kind: 'reviewer', login })
    try {
      const outcome = await cfg.mutations.removeReviewers({
        prNumber: cfg.prNumber,
        reviewers: [login],
        prRepo: cfg.prRepo
      })
      this.settle(identity, outcome, {
        onSuccess: () => {},
        onRevert: () => field.settleFailure(seq)
      })
    } finally {
      await this.finishReviewer(identity, login, () => field.settleSuccess(seq))
    }
  }

  async rerunFailingChecks(heads: { headSha?: string; expectedHeadSha?: string }): Promise<void> {
    const cfg = this.cfg
    const identity = this.identity
    const targetHeadSha =
      normalizePRCheckHeadSha(heads.expectedHeadSha) ??
      normalizePRCheckHeadSha(heads.headSha) ??
      this.checksHeadSha
    this.begin({ kind: 'rerun' })
    try {
      const outcome = await cfg.mutations.rerunChecks({
        prNumber: cfg.prNumber,
        ...heads,
        failedOnly: true,
        prRepo: cfg.prRepo
      })
      this.settle(
        identity,
        outcome,
        { onSuccess: () => {}, onRevert: () => {} },
        { rerunHeadSha: targetHeadSha }
      )
    } finally {
      await this.finish(identity, { kind: 'rerun' })
    }
  }

  resolveAutoMerge(authoritative: boolean): boolean {
    return this.autoMergeField.resolve(authoritative)
  }

  resolveState(authoritative: PRState): PRState {
    return this.stateField.resolve(authoritative)
  }

  resolveReviewerRequested(login: string, authoritative: boolean): boolean {
    const f = this.reviewerFields.get(reviewerLoginKey(login))
    return f ? f.resolve(authoritative) : authoritative
  }
}
