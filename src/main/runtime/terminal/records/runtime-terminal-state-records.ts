import type { KittyPlaceholderImages } from '../../../daemon/emulation/kitty-placeholder-images'
import { tabListOfPty } from '../../session-tabs/person/person-workspace-target'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import type { AgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import type {
  TerminalLaunchResult,
  SleepingAgentLaunchConfig
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { RuntimeSyncedLeaf } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalProjection } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalOscLinkRange } from '#shared/terminal/links/terminal-osc-link-ranges'
import type { TerminalSideEffectFact } from '#shared/terminal/output/terminal-side-effect-facts'
import type { TerminalTitleTracker } from '#shared/terminal/output/terminal-output-side-effects'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'
import type { RetainedTailRedrawCursor } from '../output/tail/terminal-tail-redraw-buffer'
import type { EndedTerminalOutput } from '../output/tail/ended-terminal-output'
import type { TerminalLineRing } from '../output/tail/terminal-line-ring'
import type { TerminalTailWaitState } from '../wait/terminal-wait-tail-state'
import type { TerminalCommandPaint } from '../input/terminal-command-paint'
import type { PtyShellOwnershipMirror } from '../query/pty-shell-ownership-mirror'
import type { LaunchEvidence } from '../launch/launch-evidence'
import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { AgentSessionOwnerBinding } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  teammateTabListKey,
  type TeammateTabListKey
} from '../../../bots/team-share/teammate-rules'
import {
  parsePersonWorkspaceKey,
  physicalWorkspaceOf
} from '#shared/workspace/identity/person-workspace-key'
import type { HostTerminalUsage } from '#shared/terminal/runtime-policy/terminal-limit-policy'

type RuntimeTerminalTailState = {
  tailBuffer: TerminalLineRing
  tailTranscriptBuffer: TerminalLineRing
  tailTranscriptChars: number
  tailPartialLine: string
  tailPendingAnsi: string
  tailRedrawCursor: RetainedTailRedrawCursor | null
  tailTruncated: boolean
  tailLinesTotal: number
  /** Line numbers whose start was cut, including the next line while its unfinished line is cut. */
  tailCutLineNumbers: readonly number[]
  /** Cached preview string; null means stale and must be derived via `readTerminalTailPreview`. */
  tailPreview: string | null
  waitBlockedAt: number | null
  tailWaitState?: TerminalTailWaitState
}

export type PtyRegistrationClaim = {
  incarnationId: PtyIncarnationId | null
  exitedIncarnations: Set<PtyIncarnationId | null>
}

export type ChatWorkerRelease = { stopped: boolean; count?: () => boolean }

export type RuntimeWorktreeTerminalSleepState = {
  worktreeId: string
  generation: number
  phase: 'stopping' | 'partial' | 'sleeping'
  /** A chat-only worker release holds the slept chat, never a new worker in that workspace. */
  workerRelease?: ChatWorkerRelease
  ptyIds: string[]
  terminalHandles: string[]
  terminalHandlesByPtyId: Record<string, string[]>
}

export type RuntimeLeafRecord = Readonly<RuntimeSyncedLeaf> &
  RuntimeTerminalTailState & {
    readonly ptyGeneration: number
    readonly connected: boolean
    writable: boolean
    lastOutputAt: number | null
    lastExitCode: number | null
    lastExitCause: TerminalExitCause | null
    lastAgentStatus: AgentStatus | null
    lastAgentStatusObservedLive: boolean
    lastOscTitle: string | null
    lastOscTitleAt: number | null
    paneTitleUpdatedAt: number | null
  }

type AdoptedRootProcess = { incarnationId: string | null; pid: number }

/** Whose tab list a terminal is in: the host's, or the teammate's own list that opened it. */
export type PtyList = 'host' | TeammateTabListKey

/** The one test of whose a PTY is, for every reader that lists or acts on a workspace's terminals
 *  for someone. `every` is only for work on the workspace itself (removal, moves, its census). A
 *  record not yet made (a pane's id alone) is the host's: a held PTY never binds a host pane. */
export function ptyInList(
  pty: Pick<RuntimePtyWorktreeRecord, 'worktreeId'> | undefined,
  list: PtyList | 'every'
): boolean {
  return list === 'every' || (pty ? listOfPty(pty) : 'host') === list
}

/** Whether a terminal filed under `filedIn` is one of `worktreeId`'s in `list`: the host list's are
 *  filed under the workspace itself, a teammate's under their own workspace, and `every` takes all
 *  that run in its folder (removal, moves, migration). */
export function ptyFiledIn(filedIn: string, worktreeId: string, list: PtyList | 'every'): boolean {
  if (list === 'every') {
    return worktreeIdsEqual(physicalWorkspaceOf(filedIn), worktreeId)
  }
  return list === 'host'
    ? worktreeIdsEqual(filedIn, worktreeId)
    : filedIn === tabListOfPty({ worktreeId, holder: list })
}

/** The list a PTY is in, from the workspace it is filed under: a teammate's own (`person:`) is theirs. */
export function listOfPty(pty: { worktreeId?: string }): PtyList {
  return teammateOfPty(pty) ?? 'host'
}

/** The teammate whose own workspace a PTY is filed under, if any. */
export function teammateOfPty(
  pty: { worktreeId?: string } | undefined
): TeammateTabListKey | undefined {
  const person = pty?.worktreeId ? parsePersonWorkspaceKey(pty.worktreeId) : null
  return person ? teammateTabListKey(person) : undefined
}

export type RuntimePtyWorktreeRecord = RuntimeTerminalTailState & {
  /** Output up to here comes live although a reply's copy holds it, so that copy is not stored. */
  tailOwedThrough?: number
  readonly ptyId: string
  readonly incarnationId: PtyIncarnationId | null
  readonly worktreeId: string
  /** Set only when no binding named the workspace; worktree-scoped stops never act on a cwd guess (#36716). */
  readonly worktreeInferredFromCwd?: true
  readonly connectionId: string | null
  runtimeSessionOwned: boolean
  readonly isWsl: boolean | null
  readonly wslDistro: string | null
  /** Stripped when recorded; read the pane through paneOfPty. */
  readonly tabId?: string | null
  /** Stripped when recorded; read the pane through paneOfPty. */
  readonly paneKey?: string | null
  /** Stripped when recorded; paneOfPty answers recordedAtGraphSequence instead. */
  readonly surfaceRecordedAtGraphSequence?: number
  savedTerminalLaunchResult?: {
    incarnationId: PtyIncarnationId | null
    launchConfig: SleepingAgentLaunchConfig | null
    launchToken: string | null
    result: TerminalLaunchResult
  }
  /** Terminals on its host as its own spawn left them; absent for reattaches, older and remote hosts. */
  spawnHostTerminalUsage?: HostTerminalUsage
  /** The ORCA_PANE_KEY the execution host reports this PTY's env exported; absent when unreported. */
  spawnPaneKey?: string | null
  /** The line count its released transcript reached, where a slept agent's cursors continue from. */
  releasedLinesTotal?: number
  /** What its process printed last before it ended on its own. */
  endedOutput?: EndedTerminalOutput | null
  /** The stopped process whose handle (and line cursors) this one took over, counted once. */
  linesContinuedFrom?: string
  launchConfig: SleepingAgentLaunchConfig | null
  launchToken: string | null
  launchIncarnationId: PtyIncarnationId | null
  launchAgent: TuiAgent | null
  /** Live command's display identity, independent of hook authority. */
  customCliLaunch?: { id: string; sawProgram?: boolean }
  /** Whether the process still runs an Orca launch; missing when main can't tell. */
  launchEvidence?: LaunchEvidence
  /** Identify flagged unmanaged --command panes before foreground reads; null for adopted/restored panes. */
  launchCommandAgent: TuiAgent | null
  /** The command it was started with goes on after its first program (`claude; make`). */
  launchHasMoreSteps?: boolean
  agentSessionOwners: AgentSessionOwnerBinding[]
  foregroundAgent: TerminalAgent | null
  readonly connected: boolean
  disconnectedAt: number | null
  lastExitCode: number | null
  lastExitCause: TerminalExitCause | null
  /** Orca ended that process unasked, so its `operator_close` is no close someone asked for. */
  lastExitUnasked?: boolean
  /** What the last command printed before the incarnation's PTY exited. */
  lastExitOutput?: { incarnationId: PtyIncarnationId | null; text: string }
  lastAgentStatus: AgentStatus | null
  lastAgentStatusObservedLive: boolean
  /** First-party OSC 9999 report, distinct from title-inferred lastAgentStatus; absent until one arrives. */
  lastExplicitAgentStatus?: {
    state: AgentStatusState
    updatedAt: number
    /** A `done` row that marks a new session owning the pane, not the end of a turn. */
    sessionBoundary?: boolean
    /** OSC 7501 done proves the program awaits input; hook done may occur mid-turn. */
    programAtRest?: boolean
    /** When OSC 7501 first reported blocked on sign-in: input would go to the login menu. */
    programSignInRequiredSince?: number
  } | null
  /** The agent whose ready screen (Claude, Kimi: ended hook turn), not a live report, set lastAgentStatus idle: a shell it exits to can leave that standing. */
  screenIdleAgent?: 'claude' | 'command-code' | 'kimi' | null
  /** Fresh foreground reads since the last new mail that did not name `screenIdleAgent`. */
  screenIdleRefusals?: number
  /** The last fresh foreground read did not name `screenIdleAgent`. */
  screenIdleUnnamed?: boolean
  lastAgentStatusStartedAtEpochMs: number | null
  /** When lastAgentStatus last turned working: a later title turn starts after an earlier Done. */
  lastAgentStatusWorkingStartedAtEpochMs?: number | null
  /** Whether a working status ended since the agent was last idle, so the current status is no start at rest. */
  lastAgentStatusEndedTurn?: boolean
  lastAgentStatusRichInvalidatedAtEpochMs: number | null
  /** While lastAgentStatus is permission: a waiting/blocked hook observed after this raised the block. */
  permissionWaitHookedAfterEpochMs?: number
  /** When a replacement process took over this PTY id; earlier hooks describe its predecessor. */
  providerGenerationResetAtEpochMs?: number
  lastOscTitle: string | null
  lastOscTitleAt: number | null
  lastOscTitleEpochMs: number | null
  /** In-memory stale-working title clear follows native-title lifetime/clock; display projects it, evidence never reads it. */
  titleDisplayClear?: { title: string; observedAt: number; observedAtEpochMs: number } | null
  managementTitle: string | null
  managementTitleAt: number | null
  controllerTitle: string | null
  title: string | null
  titleUpdatedAt: number | null
  /** Wall clock for the recorded title; absent on older or unobserved records. */
  titleObservedAtEpochMs?: number | null
  /** The name a launch or a rename gave this terminal: display only, never title evidence (#20626). */
  manualTitle?: string | null
  lastOutputAt: number | null
  /** When output last carried text: a repeated title moves only `lastOutputAt`. */
  lastTextOutputAt?: number
  /** When main began receiving a stream that had printed nothing yet; silence since then is measured quiet. */
  outputObservedSince?: number | null
  /** See terminal-command-paint.ts; absent until the pane's first output, and again after a gap or a new process. */
  commandPaint?: TerminalCommandPaint
  /** The root PID reattach discovery listed for this incarnation: an old owner's only terminal anchor. */
  adoptedRootProcess?: AdoptedRootProcess | null
}

export type RuntimePtyTabCloseAuthority = {
  handle: string
  ptyId: string
  incarnationId: PtyIncarnationId | null
  worktreeId: string
}

export type RuntimePtyTitleTrackerEntry = {
  /** A short command can finish before the provider returns its PTY id. */
  lastCommandFinishSequence?: number
  tracker: TerminalTitleTracker
  applyingChunk: boolean
  lastMobileTitleGateKey: string | null
  /** When the last title fact was emitted — throttles decorative-only repeats. */
  lastTitleFactAtMs: number | null
  chunkTouchedSessionTabs: boolean
  pendingFacts: TerminalSideEffectFact[]
  /** Run once this chunk's facts are emitted: status that readers must see after them. */
  afterFacts: (() => void)[]
  commandCodeDetector: { observe: (data: string) => boolean } | null
  /** The program's OSC 7501 activity; while set it, not the title glyph, is the PTY's status. */
  programActivity: AgentStatus | null
  /** The last observed title, so a program's activity change can re-classify it. */
  lastTitle: { raw: string; normalized: string } | null
  /** The program's mode 2031 subscription; `ending` once a finish mark arrived that the shell has not confirmed. */
  mode2031: 'subscribed' | 'ending' | null
}

export type RuntimeHeadlessTerminal = {
  attachedConnection?: number
  emulator: HeadlessEmulator
  placeholderImages: KittyPlaceholderImages
  /** Settles once a seeded model has the images its daemon kept. */
  imagesSeeded?: Promise<void>
  outputSequence: number
  writeChain: Promise<void>
  ownership: PtyShellOwnershipMirror
  /** True when the owning daemon holds authoritative scrollback, so main mirrors only the viewport. */
  providerOwnsScrollback?: boolean
  /** Output seq a renderer hydration seed already painted; queued live chunks at/below it are not rewritten. */
  rendererSeedSeq?: number
  /** Unfinished escape from skipped seed-covered chunks, written before the next uncovered chunk. */
  rendererSeedEscapeTail?: string
  /** The grid a reattach reflowed the model onto, until a PTY resize off it repaints the TUI. */
  unrepaintedReflowGrid?: { cols: number; rows: number }
  launchUnexpectedComposerCache?: {
    outputSequence: number
    cols: number
    rows: number
    agent: TuiAgent | null
    result: boolean
  }
}

export type RuntimeVisibleTerminalState = RuntimeTerminalProjection & {
  isAlternateScreen: boolean
  sequence: number
  generation: number
}

export type ProviderTerminalBufferWait = {
  snapshot: PtyProviderBufferSnapshot | null
  late: Promise<PtyProviderBufferSnapshot | null> | null
}

export type ProviderBufferAcquisition = {
  generation: number
  scrollbackRows: number
  promise: Promise<PtyProviderBufferSnapshot | null>
  timedOut: boolean
}

export type RuntimeTerminalBufferSnapshot = {
  data: string
  frameRestoreAnsi?: string
  cols: number
  rows: number
  seq?: number
  cwd?: string | null
  lastTitle?: string
  source?: 'headless' | 'renderer'
  oscLinks?: TerminalOscLinkRange[]
  alternateScreen?: boolean
  scrollbackAnsi?: string
  pendingEscapeTailAnsi?: string
  kittyKeyboardFlags?: number
}

export type HeadlessSeedMetadata = {
  cwd?: string | null
  oscLinks?: TerminalOscLinkRange[]
  preferProviderIfExisting?: boolean
  kittyKeyboardFlags?: number
  terminalOwner?: 'shell'
  providerSeq?: number
}
