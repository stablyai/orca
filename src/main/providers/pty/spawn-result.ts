import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import type { TerminalColdRestore } from '../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { DaemonLaunchNote } from '../../daemon/protocol/daemon-launch-note-protocol'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { TerminalLaunchResult } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { AgentSessionClaimedSpawnResult } from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { PtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalOwner } from '../../../shared/terminal/pty/lifecycle/terminal-owner'
import type { OpenCodeCliCapabilities } from '../../../shared/agent-launch/startup/opencode-cli-version'
import type { HostTerminalUsage } from '../../../shared/terminal/runtime-policy/terminal-limit-policy'

export type PtyProviderAttachSequence = {
  value: number
  generation: 'continued' | 'reset'
  /** Order of the daemon connection that answered, so endpoint losses order against this snapshot. */
  connection?: number
  /** Where the painted snapshot ends when a later re-snapshot covers more than `value`, the stream's attach point. */
  snapshotValue?: number
  /** Only an exact match to the admitted process can reset the sequence without replacing it. */
  sameProcessIncarnationId?: string
}

export type PtySpawnResult = TerminalLaunchResult & {
  appliedCell?: PtyCellSize
  /** Execution-host probe; absent on older hosts and reattachments. */
  openCodeCapabilities?: OpenCodeCliCapabilities
  agentSessionEnsure?: AgentSessionClaimedSpawnResult
  /** The host recorded the shell as a user of the runtime releases it names; older daemons omit it. */
  releaseUsersRecorded?: true
  /** Terminals on the spawning host after this spawn; absent from older and remote hosts. */
  hostTerminalUsage?: HostTerminalUsage
  /** App-routable id; remote relay-local handles cannot route renderer/runtime IPC. */
  id: string
  /** Opaque provider-owned identity for this process behind a reusable PTY id. */
  incarnationId?: PtyIncarnationId
  /** The provider observed this exact spawn exit before returning its spawn result. */
  exitedBeforeSpawnReply?: true
  /** Observed cause for this exact early-dead process. */
  exitCause?: TerminalExitCause
  /** Host marker proof: false means inspected/unarmed; absent means legacy and retains the client guess. */
  shellReadyArmed?: boolean
  /** OS shell PID for subtree memory collection; null when the host cannot publish one during spawn. */
  pid?: number | null
  /** Minimal allowlisted launch ownership returned by daemon reattach. */
  launchAgent?: TuiAgent
  /** The unretired launch main armed before a restart, returned by daemon reattach. */
  launchNote?: DaemonLaunchNote | null
  /** Local WSL context: null is native; undefined is unavailable/legacy. */
  wslDistro?: string | null
  /** Daemon reattach ANSI screen restore for xterm. */
  snapshot?: string
  /** Restore xterm size before snapshot replay so cursor coordinates match. */
  snapshotCols?: number
  snapshotRows?: number
  /** Normal-buffer history and mode preamble before an alternate-screen frame. */
  snapshotPrefixAnsi?: string
  /** Visual alternate-screen frame, separate so newer clients can omit it safely. */
  snapshotFrameAnsi?: string
  /** Live state to append when omitting `snapshotFrameAnsi`. */
  snapshotFrameRestoreAnsi?: string
  /** Output sequence baseline on attach, separate from process identity. */
  providerSequence?: PtyProviderAttachSequence
  /** Snapshot kitty flags seed hidden runtime query replies; renderers reassert after replay screen switches. */
  snapshotKittyKeyboardFlags?: number
  /** Main-reconciled renderer sequence for the flags attach boundary; providers cannot set this. */
  snapshotSeq?: number
  /** Ordered ownership evidence proven by the provider snapshot. */
  snapshotTerminalOwner?: TerminalOwner
  /** Fresh-spawn cwd provenance only; in-process and never sent over the wire. */
  startupCwdSource?: 'request' | 'recovered-history'
  isReattach?: boolean
  /** Measured post-attach grid only; daemon/relay leave size unchanged and must not echo requested dimensions. */
  attachedGrid?: { cols: number; rows: number }
  /** Daemon OSC title seeds main records after relaunch; never replay as terminal bytes. */
  lastTitle?: string
  isAlternateScreen?: boolean
  /** Incremental relay replay; unlike snapshot, must not clear the terminal before writing. */
  replay?: string
  /** Requested session expired before reattach; renderer reports that a new shell started. */
  sessionExpired?: boolean
  /** Crash-history restore: spawn in saved cwd and replay scrollback as read-only history. */
  coldRestore?: TerminalColdRestore
  /** Main-only flag: daemon holds seeded scrollback from a replaced session; prefer daemon snapshots without re-parsing on main. */
  historySeeded?: true
}
