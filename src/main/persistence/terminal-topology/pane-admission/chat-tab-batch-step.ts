// One step of a chat-tab batch: load what it reads, then apply its command on a slice, on the whole working copy, or plainly.

import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { LayoutRefusalCode } from '#shared/workspace-layout/workspace-layout-command-types'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { workspaceMembership } from '#shared/workspace-layout/persistence/workspace-layout-load-slice'
import type {
  LoadedWorkspaceLayout,
  WorkspaceLayoutLoadContext
} from '#shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  isLoneChooser,
  type PartitionHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import type { BatchedChatTabCommand, BatchedChatTabStep } from './chat-tab-batch-admission'
import {
  applyFullStepToFastBatch,
  asWorkingSession,
  commitSliceResultToFastBatch,
  finalizeWorkingSession,
  pickViewsForKeys,
  resolveCommandSlice,
  resolveFastBatchKeys,
  snapshotWorkingSession,
  type FastBatchState
} from './chat-tab-batch-working-slice'
import { loadPaneCommandLayout, loadPaneCommandSliceWithRefs } from './pane-admission-slice-load'
import { applyCommandToSession, type LayoutLiveContext } from './terminal-pane-admission'

/** What every step of one batch shares. */
export type ChatTabBatchInput = {
  hostId: WorkspaceSessionPartitionId
  session: WorkspaceSessionState
  views: PartitionHeldLayout | undefined
  context: WorkspaceLayoutLoadContext
  /** The test oracle's second run, which must not slice. */
  forceFullLoad: boolean
  writtenWorkspaces: Set<string>
}

/** Steps edit one working copy in place. Plain from the start without usable refs, or for good once they can't be kept current. */
export type ChatTabBatchState =
  | { kind: 'working-copy'; fast: FastBatchState }
  | { kind: 'plain'; session: WorkspaceSessionState; views: PartitionHeldLayout | undefined }

type StepSlice = NonNullable<ReturnType<typeof loadPaneCommandSliceWithRefs>>

export type ChatTabStepRead = {
  /** With a slice, the live working copy, which applying the step edits. */
  session: WorkspaceSessionState
  loaded: LoadedWorkspaceLayout
  /** The working copy's slice; null when the step needs the whole session or the batch is plain. */
  slice: StepSlice | null
}

export type ChatTabStepCommand = {
  worktreeId: string
  command: BatchedChatTabCommand
  options: LayoutLiveContext | undefined
}

type WorkingCopyState = Extract<ChatTabBatchState, { kind: 'working-copy' }>
type PlainState = Extract<ChatTabBatchState, { kind: 'plain' }>
type StepResult = { ok: true; state: ChatTabBatchState } | { ok: false; code: LayoutRefusalCode }

export function loadChatTabStep(
  input: ChatTabBatchInput,
  state: ChatTabBatchState,
  step: BatchedChatTabStep
): ChatTabStepRead {
  const { hostId, context } = input
  if (state.kind === 'plain') {
    const { session } = state
    const loaded = input.forceFullLoad
      ? loadWorkspaceLayoutWithoutReport(hostId, session, context)
      : loadPaneCommandLayout(hostId, session, step.initialIds).loaded
    return { session, loaded, slice: null }
  }
  const { fast } = state
  const slice = isLoneChooser(fast.workingViews?.[step.worktreeId])
    ? null
    : loadPaneCommandSliceWithRefs(
        hostId,
        asWorkingSession(fast),
        step.initialIds,
        fast.batchRefs,
        () => resolveFastBatchKeys(fast),
        context
      )
  if (slice) {
    return { session: asWorkingSession(fast), loaded: slice.loaded, slice }
  }
  const session = snapshotWorkingSession(fast)
  const { loaded } = loadPaneCommandLayout(hostId, session, step.initialIds)
  return { session, loaded, slice: null }
}

export function applyChatTabStep(
  input: ChatTabBatchInput,
  state: ChatTabBatchState,
  read: ChatTabStepRead,
  stepCommand: ChatTabStepCommand
): StepResult {
  if (state.kind === 'plain') {
    return applyPlain(input, state, stepCommand)
  }
  const { fast } = state
  const target =
    read.slice &&
    resolveCommandSlice(
      input.hostId,
      fast,
      read.session,
      stepCommand.command,
      stepCommand.worktreeId,
      read.slice,
      input.context
    )
  if (target) {
    return applyOnSlice(input, state, read.session, target, stepCommand)
  }
  const whole = read.slice ? snapshotWorkingSession(fast) : read.session
  return applyOnWhole(input, state, whole, stepCommand)
}

function applyOnSlice(
  { hostId, views, writtenWorkspaces }: ChatTabBatchInput,
  state: WorkingCopyState,
  liveSession: WorkspaceSessionState,
  { sliceSession, sliceKeys }: NonNullable<ReturnType<typeof resolveCommandSlice>>,
  { worktreeId, command, options }: ChatTabStepCommand
): StepResult {
  const { fast } = state
  const prevMembership = new Map<string, number>()
  for (const key of sliceKeys) {
    prevMembership.set(key, workspaceMembership(liveSession, key))
  }
  const sliceViews = pickViewsForKeys(fast.workingViews, sliceKeys)
  const applied = applyCommandToSession(hostId, sliceSession, command, sliceViews, options)
  if (!applied.value.ok) {
    return applied.value
  }
  const refsCurrent = commitSliceResultToFastBatch(
    fast,
    sliceSession,
    sliceKeys,
    prevMembership,
    applied.session,
    applied.views,
    applied.workspaces,
    worktreeId,
    writtenWorkspaces
  )
  if (refsCurrent) {
    return { ok: true, state }
  }
  const session = finalizeWorkingSession(fast.working, fast.emptiedFields, fast.clonedMaps)
  return { ok: true, state: plainAfter(fast, session, views) }
}

/** Applies this step on a detached snapshot of the whole working copy, keeping what earlier steps did. */
function applyOnWhole(
  { hostId, views, writtenWorkspaces }: ChatTabBatchInput,
  state: WorkingCopyState,
  session: WorkspaceSessionState,
  { worktreeId, command, options }: ChatTabStepCommand
): StepResult {
  const { fast } = state
  const applied = applyCommandToSession(hostId, session, command, fast.workingViews, options)
  if (!applied.value.ok) {
    return applied.value
  }
  if (applied.views !== undefined) {
    fast.workingViews = { ...applied.views }
    fast.viewsChanged = true
  }
  if (!applied.session) {
    return { ok: true, state }
  }
  const refsCurrent = applyFullStepToFastBatch(
    fast,
    applied.session,
    applied.workspaces ?? [worktreeId],
    writtenWorkspaces,
    applied.workspaces
  )
  return { ok: true, state: refsCurrent ? state : plainAfter(fast, applied.session, views) }
}

function applyPlain(
  { hostId, writtenWorkspaces }: ChatTabBatchInput,
  { session, views }: PlainState,
  { worktreeId, command, options }: ChatTabStepCommand
): StepResult {
  const applied = applyCommandToSession(hostId, session, command, views, options)
  if (!applied.value.ok) {
    return applied.value
  }
  if (applied.session) {
    for (const key of applied.workspaces ?? [worktreeId]) {
      writtenWorkspaces.add(key)
    }
  }
  return {
    ok: true,
    state: {
      kind: 'plain',
      session: applied.session ?? session,
      views: applied.views !== undefined ? applied.views : views
    }
  }
}

function plainAfter(
  fast: FastBatchState,
  session: WorkspaceSessionState,
  storedViews: PartitionHeldLayout | undefined
): PlainState {
  return { kind: 'plain', session, views: fast.viewsChanged ? fast.workingViews : storedViews }
}
