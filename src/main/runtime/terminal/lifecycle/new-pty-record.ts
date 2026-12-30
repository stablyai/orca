import { cloneAgentSessionOwnerBinding } from '#shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyRegistry } from './pty-registry-contract'

type ClaimedPtyState = NonNullable<Parameters<PtyRegistry['recordPtyWorktree']>[2]>

type PaneClaim = {
  tabId?: string | null
  paneKey?: string | null
  surfaceRecordedAtGraphSequence?: number
}

/** A terminal record's update with no pane claim: main's layout answers for the pane. */
export function withoutPaneClaim<State extends PaneClaim>(
  state: State
): Omit<State, keyof PaneClaim> {
  const {
    tabId: _tabId,
    paneKey: _paneKey,
    surfaceRecordedAtGraphSequence: _stamp,
    ...rest
  } = state
  return rest
}

/** What a spawn, inventory or restore saw of a terminal; the pane it claims is left out. */
export type ObservedPtyState = ReturnType<typeof withoutPaneClaim<ClaimedPtyState>>

/** The first record of a terminal: nothing launched, shown or printed yet beyond what was observed. */
export function newPtyRecord(
  {
    ptyId,
    worktreeId,
    connectionId,
    wslDistro
  }: Pick<RuntimePtyWorktreeRecord, 'ptyId' | 'worktreeId' | 'connectionId' | 'wslDistro'>,
  state: ObservedPtyState,
  titleObservedAt: number | null
): RuntimePtyWorktreeRecord {
  return {
    ptyId,
    incarnationId: state.incarnationId ?? null,
    worktreeId,
    ...(state.worktreeInferredFromCwd ? { worktreeInferredFromCwd: true } : {}),
    connectionId,
    runtimeSessionOwned: state.runtimeSessionOwned ?? false,
    isWsl: state.isWsl ?? null,
    wslDistro,
    ...(state.spawnPaneKey ? { spawnPaneKey: state.spawnPaneKey } : {}),
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: null,
    launchCommandAgent: null,
    agentSessionOwners: (state.agentSessionOwners ?? []).map(cloneAgentSessionOwnerBinding),
    foregroundAgent: null,
    connected: state.connected ?? true,
    disconnectedAt: state.connected === false ? Date.now() : null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: null,
    lastOscTitleAt: null,
    lastOscTitleEpochMs: null,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: state.title || null,
    titleUpdatedAt: titleObservedAt,
    titleObservedAtEpochMs: titleObservedAt !== null ? Date.now() : null,
    lastOutputAt: state.lastOutputAt ?? null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailCutLineNumbers: [],
    tailPartialLineCutRanges: [],
    tailPreview: state.preview ?? '',
    waitBlockedAt: null
  }
}
