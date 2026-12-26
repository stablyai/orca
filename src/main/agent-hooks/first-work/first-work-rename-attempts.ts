import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { movingFolderSources } from '../../persistence/loading-store/worktree-metadata/moving-folder-rename-source'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { ownRetainedString } from '#shared/text/own-retained-string'
import { BoundedMap } from '#shared/collections/bounded-map'
import { clampConversationNameFirstPrompt } from '#shared/source-control/ai/generation/conversation-name-generation'
import type {
  BranchAutoRenameAttemptEvent,
  BranchAutoRenameOutcome
} from '../../../shared/worktree/branch-auto-rename-attempt'
import type { FirstWorkBranchRenameDeps } from './first-work-branch-rename-deps'
import {
  clearFirstWorkGenerationFailures,
  FIRST_WORK_GENERATION_RETRY_DELAYS_MS,
  pauseFirstWorkAutomaticAttempts,
  recordFirstWorkGenerationFailure,
  resetFirstWorkGenerationBackoff
} from './first-work-generation-backoff'

export type FirstWorkRenameVerdict = {
  outcome: BranchAutoRenameOutcome
  /** Settled verdicts stop automatic attempts for this workspace incarnation. */
  settles: boolean
  /** Counts toward the automatic backoff. */
  generationFailed?: true
  historySource?: FolderSource
  /** No checked-out branch: pauses automatic attempts without counting as a failure. */
  noBranch?: true
}

export type FirstWorkAttemptResult = {
  attemptId: number
  outcome: BranchAutoRenameOutcome
  finishedAt: number
}

export type FirstWorkAttempt = {
  readonly attemptId: number
  readonly workspaceAgent: string | undefined
  /** False once the workspace was replaced, the lookup expired or a newer attempt superseded this one. */
  isCurrent: () => boolean
  expireLookup: () => void
  /** Throws when the workspace was deleted and recreated since admission. */
  assertIncarnation: () => void
  isIncarnationCurrent: () => boolean
}

export type FirstWorkAttemptDeps = {
  /** Identifies one workspace incarnation; null when the workspace is gone. */
  readIncarnation: (worktreeId: string) => string | null
}

let notifyAttempt: (event: BranchAutoRenameAttemptEvent) => void = () => {}

/** The desktop UI installs this; headless serve has no listener. */
export function installFirstWorkAttemptNotifier(
  notifier: (event: BranchAutoRenameAttemptEvent) => void
): void {
  notifyAttempt = notifier
}

type AttemptEntry = {
  incarnation: string
  attemptId: number
  lookupExpired: boolean
  promise: Promise<FirstWorkAttemptResult>
}

export class FirstWorkWorkspaceReplacedError extends Error {
  constructor() {
    super('workspace was replaced during the rename attempt')
  }
}

// Cache only definitive verdicts, keyed by incarnation so a recreated workspace is not suppressed.
const inFlight = new Map<string, AttemptEntry>()
const settled = new Map<string, string>()
const workspaceAgents = new Map<string, { incarnation: string; agent: string }>()
let lastAttemptId = 0
export const FIRST_WORK_BRANCH_RENAME_SETTLED_CACHE_LIMIT = 500

// A folder project's terminal has no chat journal or Git fallback. Keep failed prompts in memory only.
export type FolderPrompt = {
  prompt: string
  observedAt: number
  workspaceAgent?: string
  checkHistory?: boolean
}
const folderRetryPrompts = new BoundedMap<string, FolderPrompt>({ maxEntries: 32 })

type FolderSource = NonNullable<WorktreeMeta['folderRenameSource']>

// Keep the retry limit even when other workspaces evict this one from the settled cache.
let historyFailures = new WeakMap<FolderSource, number>()

export function exhaustedFolderHistory(source: FolderSource): boolean {
  return (historyFailures.get(source) ?? 0) >= FIRST_WORK_GENERATION_RETRY_DELAYS_MS.length
}

export function firstFolderTurn(row?: WorktreeMeta): FolderSource | undefined {
  return row && (movingFolderSources.get(row) ?? row.folderRenameSource)
}

export function recordFirstFolderTurn(
  worktreeId: string,
  deps: FirstWorkBranchRenameDeps,
  observed?: FolderSource,
  recovered = false
): { previous?: FolderSource; blocked?: 'project-moving' | 'interrupted' } {
  const row = deps.getFolderRenameMeta?.(worktreeId)
  if (!row?.pendingFirstAgentMessageRename) {
    return {}
  }
  const previous = firstFolderTurn(row)
  const first =
    recovered && observed && previous && observed.observedAt < previous.observedAt
      ? observed
      : (previous ?? observed)
  const project = deps.getFolderProject?.(worktreeId)
  if (project && isWslMoveRepoBlocked(project)) {
    if (first && first !== row.folderRenameSource) {
      movingFolderSources.set(row, first)
    }
    return { previous, blocked: 'project-moving' }
  }
  if (project && first && first !== row.folderRenameSource) {
    try {
      deps.setFolderRenameSource?.(worktreeId, first)
      movingFolderSources.delete(row)
    } catch (error) {
      movingFolderSources.set(row, first)
      console.warn('[auto-branch-rename] could not save first turn:', error)
      return { previous, blocked: 'interrupted' }
    }
  }
  return { previous }
}

export function retainFolderPrompt(incarnation: string, first: FolderPrompt): void {
  folderRetryPrompts.set(incarnation, {
    ...first,
    prompt: ownRetainedString(clampConversationNameFirstPrompt(first.prompt))
  })
}

export function rememberFolderRetryPrompt(
  worktreeId: string,
  incarnation: string,
  first: FolderPrompt,
  outcome: BranchAutoRenameOutcome,
  deps: FirstWorkBranchRenameDeps
): void {
  if (
    (outcome.kind !== 'failed' && outcome.kind !== 'deferred') ||
    !deps.getFolderProject?.(worktreeId) ||
    !deps.getSettings().autoRenameBranchFromWork ||
    !deps.isPendingFirstAgentMessageRename?.(worktreeId) ||
    deps.readIncarnation(worktreeId) !== incarnation
  ) {
    return
  }
  const current = folderRetryPrompts.get(incarnation)
  if (
    !current ||
    first.observedAt < current.observedAt ||
    (current.checkHistory && !first.checkHistory && first.observedAt === current.observedAt)
  ) {
    retainFolderPrompt(incarnation, first)
  }
}

export function folderRetryPrompt(
  incarnation: string,
  row: WorktreeMeta | undefined
): FolderPrompt | undefined {
  const retained = folderRetryPrompts.get(incarnation)
  const first = firstFolderTurn(row)
  if (first && retained && retained.observedAt > first.observedAt) {
    folderRetryPrompts.delete(incarnation)
    return
  }
  return retained
}

export function resetFirstWorkBranchRenameState(): void {
  historyFailures = new WeakMap()
  folderRetryPrompts.clear()
  inFlight.clear()
  settled.clear()
  workspaceAgents.clear()
  resetFirstWorkGenerationBackoff()
}

export function isFirstWorkRenameSettled(worktreeId: string, incarnation: string): boolean {
  const settledIncarnation = settled.get(worktreeId)
  if (settledIncarnation !== undefined && settledIncarnation !== incarnation) {
    settled.delete(worktreeId)
    return false
  }
  return settledIncarnation === incarnation
}

/** Stops automatic attempts for this incarnation, as a definitive verdict would. */
export function settleFirstWorkRename(worktreeId: string, incarnation: string): void {
  clearFirstWorkGenerationFailures(worktreeId)
  rememberSettled(worktreeId, incarnation)
}

/** The running attempt a click may join: same incarnation and still able to generate. */
export function runningFirstWorkAttempt(
  worktreeId: string,
  incarnation: string
): { attemptId: number; promise: Promise<FirstWorkAttemptResult> } | null {
  const entry = inFlight.get(worktreeId)
  return entry && entry.incarnation === incarnation && !entry.lookupExpired ? entry : null
}

/** Attempt `attemptId`'s result once it settles; null when it is not the one running (already finished). */
export function waitForFirstWorkAttempt(
  worktreeId: string,
  attemptId: number
): Promise<FirstWorkAttemptResult> | null {
  const entry = inFlight.get(worktreeId)
  return entry?.attemptId === attemptId ? entry.promise : null
}

function rememberSettled(worktreeId: string, incarnation: string, keepPrompt = false): void {
  if (!keepPrompt) {
    folderRetryPrompts.delete(incarnation)
  }
  // Bound long-lived deduplication at the cost of occasional re-probes.
  settled.delete(worktreeId)
  settled.set(worktreeId, incarnation)
  while (settled.size > FIRST_WORK_BRANCH_RENAME_SETTLED_CACHE_LIMIT) {
    const oldest = settled.keys().next().value
    if (typeof oldest !== 'string') {
      return
    }
    settled.delete(oldest)
  }
}

/** The agent of this incarnation's last attempt, for a retry that has no agent event. */
export function lastFirstWorkAgent(worktreeId: string, incarnation: string): string | undefined {
  const last = workspaceAgents.get(worktreeId)
  return last?.incarnation === incarnation ? last.agent : undefined
}

function rememberWorkspaceAgent(worktreeId: string, incarnation: string, agent: string): void {
  workspaceAgents.delete(worktreeId)
  workspaceAgents.set(worktreeId, { incarnation, agent })
  for (const oldest of workspaceAgents.keys()) {
    if (workspaceAgents.size <= FIRST_WORK_BRANCH_RENAME_SETTLED_CACHE_LIMIT) {
      return
    }
    workspaceAgents.delete(oldest)
  }
}

/** Admits one attempt; a stale entry for another incarnation is superseded, never joined. */
export function startFirstWorkAttempt(
  worktreeId: string,
  incarnation: string,
  run: (attempt: FirstWorkAttempt) => Promise<FirstWorkRenameVerdict>,
  deps: FirstWorkAttemptDeps,
  workspaceAgent: string | undefined
): { attemptId: number; promise: Promise<FirstWorkAttemptResult> } {
  const attemptId = ++lastAttemptId
  const incarnationCurrent = () => deps.readIncarnation(worktreeId) === incarnation
  const entry: AttemptEntry = {
    incarnation,
    attemptId,
    lookupExpired: false,
    promise: Promise.resolve({ attemptId, outcome: { kind: 'failed' }, finishedAt: 0 })
  }
  const attempt: FirstWorkAttempt = {
    attemptId,
    workspaceAgent,
    isCurrent: () =>
      inFlight.get(worktreeId) === entry && !entry.lookupExpired && incarnationCurrent(),
    expireLookup: () => {
      entry.lookupExpired = true
    },
    isIncarnationCurrent: incarnationCurrent,
    assertIncarnation: () => {
      if (!incarnationCurrent()) {
        throw new FirstWorkWorkspaceReplacedError()
      }
    }
  }
  if (workspaceAgent) {
    rememberWorkspaceAgent(worktreeId, incarnation, workspaceAgent)
  }
  inFlight.set(worktreeId, entry)
  notifyAttempt({ executionHostId: 'local', worktreeId, attemptId, phase: 'started' })
  entry.promise = settleAttempt(worktreeId, entry, () => run(attempt), incarnationCurrent)
  return entry
}

async function settleAttempt(
  worktreeId: string,
  entry: AttemptEntry,
  run: () => Promise<FirstWorkRenameVerdict>,
  incarnationCurrent: () => boolean
): Promise<FirstWorkAttemptResult> {
  let verdict: FirstWorkRenameVerdict
  try {
    verdict = await run()
  } catch (error) {
    if (!(error instanceof FirstWorkWorkspaceReplacedError)) {
      console.warn('[auto-branch-rename] rename attempt failed:', error)
    }
    verdict = {
      outcome:
        error instanceof FirstWorkWorkspaceReplacedError
          ? { kind: 'ineligible', reason: 'unavailable' }
          : { kind: 'deferred', reason: 'interrupted' },
      settles: false
    }
  }
  // A replaced or superseded attempt's verdict must not gate, pause or back off its successor.
  const isEntry = inFlight.get(worktreeId) === entry
  if (isEntry && incarnationCurrent()) {
    if (verdict.settles) {
      clearFirstWorkGenerationFailures(worktreeId)
      rememberSettled(worktreeId, entry.incarnation, verdict.outcome.kind === 'failed')
    } else if (verdict.generationFailed) {
      recordFirstWorkGenerationFailure(worktreeId, entry.incarnation)
      const source = verdict.historySource
      if (
        source &&
        verdict.outcome.kind === 'deferred' &&
        verdict.outcome.reason === 'history-unreadable'
      ) {
        historyFailures.set(source, (historyFailures.get(source) ?? 0) + 1)
        if (exhaustedFolderHistory(source)) {
          clearFirstWorkGenerationFailures(worktreeId)
          rememberSettled(worktreeId, entry.incarnation, true)
        }
      }
    } else if (verdict.noBranch && !isFirstWorkRenameSettled(worktreeId, entry.incarnation)) {
      // A Dismiss that landed mid-attempt already settled the incarnation; leave no pause behind.
      pauseFirstWorkAutomaticAttempts(worktreeId, entry.incarnation)
    }
  }
  if (isEntry) {
    inFlight.delete(worktreeId)
  }
  const result = { attemptId: entry.attemptId, outcome: verdict.outcome, finishedAt: Date.now() }
  notifyAttempt({ executionHostId: 'local', worktreeId, phase: 'finished', ...result })
  return result
}
