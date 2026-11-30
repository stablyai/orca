import type { TranscriptNativeWatcher } from '../../../shared/agent-hook-listener/transcripts/transcript-native-watcher'

/** Model time, the stopwatch Claude's and Codex's hooks can keep: a turn is open, no lead tool runs,
 *  no one is asked. */
export type TerminalModelWait = {
  agent: ModelWaitAgent
  /** The pane's last hook: the stopwatch's start. */
  since: number
  turnKey: string
  /** A lead tool looks open, but this Claude never sent PostToolBatch, which closes tools whose
   *  PostToolUse never came (older Claude, or one long run): only the screen can say it still runs. */
  toolMaybeOpen: boolean
  /** False once a hook moved the stopwatch, or the turn ended, after this look began. */
  stillWaiting: () => boolean
  /** The screen shows a tool running: model time can only start after it. */
  toolSeenRunning: () => void
  /** Codex's reply area a few seconds after the stretch's hook; absent until then, or after a restart. */
  startScreen?: string
  /** The reply area moved since `startScreen` (a reply streamed, when `output`), or this is the
   *  first readable one: it becomes `startScreen` and the stopwatch starts again from now. */
  outputSeen: (screen: string, output: boolean) => void
  /** When a reply was last seen on screen: a tool that returned before it is no stall. */
  outputSeenAt?: number
  /** Nothing to tell, and nothing new without a change to the transcript: no timer until one comes. */
  suspendUntilTranscriptChanges: () => void
  /** The lead agent's transcript, as its last hook named it. */
  transcriptPath?: string
  /** What this stretch's transcript read found (undefined before one): a repeat look needs no read,
   *  and its notice keeps the same key. */
  toolReturn: () => TranscriptToolReturn | undefined
  setToolReturn: (read: TranscriptToolReturn) => void
}

/** `stamp`: the transcript's size and change time when read, so an unchanged one isn't read again. */
export type TranscriptToolReturn = { at: number | null; stamp?: string }

export type ModelWaitAgent = 'claude' | 'codex'

export type PaneModelWait = {
  /** Where the wait lives now: a pane move rekeys it. */
  paneKey: string
  agent: ModelWaitAgent
  tools: Set<string>
  since: number
  turnKey: string
  /** The lead's Claude session: a nested `claude -p` in its Bash tool shares the pane key. */
  session?: string
  transcriptPath?: string
  /** The stretch (its `since`) whose transcript was read, and what the read found. */
  transcriptRead?: { since: number; read: TranscriptToolReturn }
  startScreen?: string
  outputSeenAt?: number
  suspend?: boolean
  watcher?: TranscriptNativeWatcher
}
