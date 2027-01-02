import * as z from 'zod'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { useAppStore } from '@/store'
import { clearRememberedChangeScope } from './change-scope'
import type { AppState } from '@/store/types'
import type {
  PullRequestFieldRevisions,
  PullRequestGenerationFields
} from '@/store/slices/hosted-review/generation/pull-request-generation-state'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  clearCommitDraft,
  readCommitDraft,
  readSavedReviewText,
  saveCommitDraft,
  saveReviewText,
  sentCommitKey,
  subscribeCommitDraft,
  subscribeWorktreeCommitDraftRetirement
} from '@/lib/source-control/drafts/source-control-commit-draft-session'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type {
  GitConflictOperation,
  GitStatusResult,
  GitUpstreamStatus,
  RebaseStopToken
} from '#shared/git/status/git-status-types'
import type { SourceControlActionError } from '../sync/action-error'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'
import { formatSentCommit, parseSentCommit, type SentCommit } from '../commit/sent-commit'
import {
  createPrIntentCurrentTargetConflictsWithToken,
  type CreatePrIntentCurrentTarget,
  type CreatePrIntentRunToken
} from '../review/create-pr-intent-flow'

// `unsupported`: an older host without the probe, which callers treat as off.
export type RebaseAutoStashSetting = boolean | 'unsupported' | null

/**
 * Orca's own rebase of this branch integrated this upstream tip, so the remote only holds old
 * copies. done: just finished; active: a diverged reading has matched it. Mismatches retire it.
 * behind is pinned at the first match: the old copies never change count at the same upstream tip,
 * so a different count means the local history was reset or rewritten outside Orca.
 */
export type OrcaRebaseMarker = {
  branch: string
  upstreamOid: string
  state: 'done' | 'active'
  behind?: number
  // Resulting local HEAD of the proven Orca rebase; required for collision Force Push promotion.
  headOid?: string
}

/** The stop the panel last read; Continue sends it back so Git only continues what was shown. */
export type RebaseStopReading = {
  token: RebaseStopToken
  indexObservation?: string
  branch: string | null
  // Git cannot continue this stop. empty: nothing to commit, so Abort or finish in a terminal; stopped: Git paused
  // for its own reason (edit, break, exec), so Abort or finish in a terminal.
  blocked: 'empty' | 'stopped' | null
}

/** The automatic stop read failed for this HEAD; the strip says so and offers a retry. */
export type RebaseStopInspectFailure = {
  head: string | null
  message: string | null
}

/** Create PR text for one branch: only what the user or AI filled in, so defaults still apply. */
type CreateReviewDraft = {
  branch: string
  fields: Partial<PullRequestGenerationFields>
  // Above zero only for a field the user edited.
  revisions: Partial<PullRequestFieldRevisions>
}

/** Everything Source Control tracks for one worktree copy; lives past panel/section unmounts. */
type WorktreeOperationRecord = {
  readonly draftKey: string
  draft: string
  createReviewDraft: CreateReviewDraft | null
  commitError: string | null
  /** Its answer was lost, so commitError offers no repair. */
  commitMayBeDone: boolean
  // The last commit sent from here; status shows when a failed one was finished elsewhere.
  sentCommit: SentCommit | null
  isCommitting: boolean
  isAbortingOperation: boolean
  // Also holds isAbortingOperation so every conflict-operation gate covers Continue.
  isContinuingRebase: boolean
  // null until probed; Git refuses a rebase over tracked changes unless this is on.
  rebaseAutoStash: RebaseAutoStashSetting
  rebaseStop: RebaseStopReading | null
  rebaseStopInspectFailure: RebaseStopInspectFailure | null
  // Orca started this rebase; once done it hides Pull/Sync/Fast-forward, never enables a force path.
  orcaRebase: OrcaRebaseMarker | null
  remoteActionError: SourceControlActionError | null
  remoteActionSequence: number
  generateInFlight: boolean
  generateError: string | null
  isCreatingPr: boolean
  /** The run that owns this copy's Create PR intent; null when idle or invalidated. */
  createPrIntentRun: CreatePrIntentRunToken | null
  createPrIntentNotice: CreatePrIntentNotice | null
  createPrIntentTarget: CreatePrIntentCurrentTarget
  observedConflictOperation: GitConflictOperation
  // This copy's own last answers; the store's status slots may hold a same-id twin's.
  observedStatus: Pick<GitStatusResult, 'branch' | 'head' | 'entries'> | null
  // Restarts when a remote action fails, as the failed command itself may have moved the counts.
  observedUpstream: { branch: string | null; status: GitUpstreamStatus } | null
}

export type WorktreeOperationStore = StoreApi<WorktreeOperationRecord>

type Entry = {
  store: WorktreeOperationStore
  worktreeId: string
  hostId: ExecutionHostId | null
  instanceId: string | undefined
  stopDraftSync: () => void
}

const entries = new Map<string, Entry>()
const retiredStores = new WeakSet<WorktreeOperationStore>()
let retiringSubscribed = false

function isLocalHost(hostId: ExecutionHostId | null): boolean {
  return hostId === null || hostId === LOCAL_EXECUTION_HOST_ID
}

// Local copies keep the bare-id draft key so teardown's legacy clear still finds them.
function commitDraftKey(worktreeId: string, hostId: ExecutionHostId | null): string {
  return isLocalHost(hostId) ? worktreeId : `${hostId}::${worktreeId}`
}

const SavedCreateReviewDraft = lazyZodSchema(() =>
  z.object({
    branch: z.string(),
    fields: z
      .object({ base: z.string(), title: z.string(), body: z.string(), draft: z.boolean() })
      .partial(),
    revisions: z
      .object({ base: z.number(), title: z.number(), body: z.number(), draft: z.number() })
      .partial()
  })
)

function readSavedCreateReviewDraft(draftKey: string): CreateReviewDraft | null {
  const saved = readSavedReviewText(draftKey)
  try {
    return saved ? (SavedCreateReviewDraft.safeParse(JSON.parse(saved)).data ?? null) : null
  } catch {
    return null
  }
}

function createRecord(draftKey: string): WorktreeOperationRecord {
  return {
    draftKey,
    draft: readCommitDraft(draftKey),
    createReviewDraft: readSavedCreateReviewDraft(draftKey),
    commitError: null,
    commitMayBeDone: false,
    sentCommit: parseSentCommit(readCommitDraft(sentCommitKey(draftKey))),
    isCommitting: false,
    isAbortingOperation: false,
    isContinuingRebase: false,
    rebaseAutoStash: null,
    rebaseStop: null,
    rebaseStopInspectFailure: null,
    orcaRebase: null,
    remoteActionError: null,
    remoteActionSequence: 0,
    generateInFlight: false,
    generateError: null,
    isCreatingPr: false,
    createPrIntentRun: null,
    createPrIntentNotice: null,
    createPrIntentTarget: {},
    observedConflictOperation: 'unknown',
    observedStatus: null,
    observedUpstream: null
  }
}

// Inert record for a panel with no worktree; consumers refuse to act without one.
const UNOWNED_STORE: WorktreeOperationStore = createStore(() => createRecord(''))

function retire(key: string, entry: Entry): void {
  entries.delete(key)
  retiredStores.add(entry.store)
  // A late finally on the detached store can no longer claim the run or resurrect the draft.
  entry.store.setState({ createPrIntentRun: null })
  entry.stopDraftSync()
  clearCommitDraft(entry.store.getState().draftKey)
}

function hostRows(entry: Entry, worktreesByRepo: AppState['worktreesByRepo']) {
  return getIndexedWorktreesById(worktreesByRepo, entry.worktreeId).filter(
    // Why unstamped rows match any host: discovery backfills hostId after the row first lands.
    (row) => entry.hostId === null || row.hostId === undefined || row.hostId === entry.hostId
  )
}

function entryIsRetired(entry: Entry, worktreesByRepo: AppState['worktreesByRepo']): boolean {
  const rows = hostRows(entry, worktreesByRepo)
  if (rows.length === 0) {
    return false
  }
  // A reused id with a new instance is a different worktree.
  return (
    entry.instanceId !== undefined &&
    rows.every((row) => row.instanceId !== undefined && row.instanceId !== entry.instanceId)
  )
}

/** Called only by successful removal or an authoritative purge, never by catalog absence. */
function retireRemovedWorktreeOperationStores(worktreeId: string, hostId?: ExecutionHostId): void {
  for (const [key, entry] of entries) {
    if (entry.worktreeId !== worktreeId) {
      continue
    }
    if (hostId !== undefined && (entry.hostId ?? LOCAL_EXECUTION_HOST_ID) !== hostId) {
      continue
    }
    retire(key, entry)
  }
}

function subscribeRetirement(): void {
  retiringSubscribed = true
  subscribeWorktreeCommitDraftRetirement(retireRemovedWorktreeOperationStores)
  useAppStore.subscribe((state, previous) => {
    if (
      state.activeWorktreeId !== previous.activeWorktreeId ||
      state.activeWorkspaceExecutionHostId !== previous.activeWorkspaceExecutionHostId
    ) {
      clearRememberedChangeScope()
    }
    const worktreesByRepo = selectWorktreesByRepo(state)
    if (worktreesByRepo === selectWorktreesByRepo(previous)) {
      return
    }
    for (const [key, entry] of entries) {
      if (entryIsRetired(entry, worktreesByRepo)) {
        retire(key, entry)
      }
    }
  })
}

/** The copy's record if a panel made one; an answer with no known host belongs to no record. */
export function findWorktreeOperationStore(
  worktreeId: string,
  hostId: ExecutionHostId | null
): WorktreeOperationStore | undefined {
  return hostId ? entries.get(`${hostId}::${worktreeId}`)?.store : undefined
}

/** One store per host/worktree/instance; a reused id with a new instance never inherits state. */
export function getWorktreeOperationStore(
  worktreeId: string | null,
  hostId: ExecutionHostId | null,
  instanceId: string | undefined
): WorktreeOperationStore {
  if (!worktreeId) {
    return UNOWNED_STORE
  }
  if (!retiringSubscribed) {
    subscribeRetirement()
  }
  const key = `${hostId ?? LOCAL_EXECUTION_HOST_ID}::${worktreeId}`
  const existing = entries.get(key)
  if (existing) {
    if (!instanceId || !existing.instanceId || existing.instanceId === instanceId) {
      // Why adopt: rows hydrate their instance id after the first render.
      existing.instanceId ??= instanceId
      return existing.store
    }
    retire(key, existing)
  }
  const draftKey = commitDraftKey(worktreeId, hostId)
  const store = createStore<WorktreeOperationRecord>(() => createRecord(draftKey))
  let reviewText = readSavedReviewText(draftKey)
  const stopDraftSync = subscribeCommitDraft(draftKey, () => {
    const draft = readCommitDraft(draftKey)
    if (draft !== store.getState().draft) {
      store.setState({ draft })
    }
    const sent = readCommitDraft(sentCommitKey(draftKey))
    if (!store.getState().isCommitting && sent !== formatSentCommit(store.getState().sentCommit)) {
      store.setState({ sentCommit: parseSentCommit(sent) })
    }
    const saved = readSavedReviewText(draftKey)
    if (saved !== reviewText) {
      reviewText = saved
      if (saved !== JSON.stringify(store.getState().createReviewDraft)) {
        store.setState({ createReviewDraft: readSavedCreateReviewDraft(draftKey) })
      }
    }
  })
  entries.set(key, { store, worktreeId, hostId, instanceId, stopDraftSync })
  return store
}

/** Saved like the draft, so a run that quit meanwhile still learns that the commit was made. */
export function writeSentCommit(
  store: WorktreeOperationStore,
  sentCommit: SentCommit | null
): void {
  store.setState({ sentCommit })
  if (store !== UNOWNED_STORE && !retiredStores.has(store)) {
    saveCommitDraft(sentCommitKey(store.getState().draftKey), formatSentCommit(sentCommit))
  }
}

/** Draft writes also reach the saved copy, which remounts and the next run read. */
export function writeWorktreeCommitDraft(
  store: WorktreeOperationStore,
  update: string | ((draft: string) => string)
): void {
  const { draft, draftKey } = store.getState()
  const next = typeof update === 'function' ? update(draft) : update
  if (next === draft) {
    return
  }
  store.setState({ draft: next })
  if (store !== UNOWNED_STORE && !retiredStores.has(store)) {
    saveCommitDraft(draftKey, next)
  }
}

/** The kept Create PR text, or null when it was written for another branch. */
export function readCreateReviewDraft(
  store: WorktreeOperationStore,
  branch: string
): CreateReviewDraft | null {
  const { createReviewDraft } = store.getState()
  return createReviewDraft?.branch === branch ? createReviewDraft : null
}

function writeCreateReviewDraft(
  store: WorktreeOperationStore,
  createReviewDraft: CreateReviewDraft | null
): void {
  store.setState({ createReviewDraft })
  if (!retiredStores.has(store)) {
    const text = createReviewDraft ? JSON.stringify(createReviewDraft) : ''
    saveReviewText(store.getState().draftKey, text)
  }
}

export function keepCreateReviewFields(
  store: WorktreeOperationStore,
  branch: string,
  fields: CreateReviewDraft['fields'],
  revisions: CreateReviewDraft['revisions'] = {}
): void {
  if (store === UNOWNED_STORE) {
    return
  }
  const kept = readCreateReviewDraft(store, branch)
  writeCreateReviewDraft(store, {
    branch,
    fields: { ...kept?.fields, ...fields },
    revisions: { ...kept?.revisions, ...revisions }
  })
}

/** The review exists, so its text must not come back in the branch's next one. */
export function forgetCreateReviewDraft(store: WorktreeOperationStore, branch: string): void {
  if (readCreateReviewDraft(store, branch)) {
    writeCreateReviewDraft(store, null)
  }
}

/** A landed switch clears the last action error, which belonged to the previous branch. */
export function clearLandedBranchSwitchError(store: WorktreeOperationStore): void {
  if (store.getState().remoteActionError) {
    store.setState({ remoteActionError: null })
  }
}

export function setCreatePrIntentNotice(
  store: WorktreeOperationStore,
  notice: CreatePrIntentNotice | null
): void {
  store.setState({ createPrIntentNotice: notice })
}

/** The run still owns the copy and the user has not moved its branch or base underneath it. */
export function createPrIntentRunIsCurrent(
  store: WorktreeOperationStore,
  token: CreatePrIntentRunToken
): boolean {
  const { createPrIntentRun, createPrIntentTarget } = store.getState()
  return (
    createPrIntentRun === token &&
    !createPrIntentCurrentTargetConflictsWithToken(token, createPrIntentTarget)
  )
}
