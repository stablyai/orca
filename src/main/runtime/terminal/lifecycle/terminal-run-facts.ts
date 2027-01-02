import {
  spawnCommitBindingOrigin,
  type PtySpawnCommitOrigin
} from '../../../persistence/loading-store/terminal-bindings/pty-binding-span'
import {
  isTerminalHoverOrWheelReportOnly,
  isTerminalPointerReportOnly,
  isUntypedTerminalInput
} from '#shared/terminal/input/terminal-untyped-input'
import {
  isDrivingInputKind,
  type TerminalInputKind
} from '#shared/terminal/input/terminal-input-kind'
import type { SessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'

export type TerminalRunFacts = {
  /** This process was started for its pane, not reattached, adopted or cold-restored. */
  freshSpawn: boolean
  /** When input first drove this process, from any client or driver; null if none has. */
  firstUserInputAt: number | null
  /** Like firstUserInputAt, but not from Orca's own orchestration writes. */
  firstClientInputAt: number | null
}

export type TerminalSpawnCommit = Parameters<typeof spawnCommitBindingOrigin>[0] & {
  id: string
  incarnationId?: string
  coldRestore?: object
  /** Taken before the spawn, or a fast process's first report would read as older than it. */
  spawnRequestedAt?: number
}

/** A cold restore starts a new process for a pane that had one, so it is never fresh. */
type TerminalRunSpawnOrigin = PtySpawnCommitOrigin | 'cold-restore'

type TerminalRunRecord = {
  incarnationId: string | null
  spawnOrigin: TerminalRunSpawnOrigin
  firstUserInputAt: number | null
  firstClientInputAt: number | null
  /** When main committed a process it started (spawn, split or cold restore); null for one it
   *  attached to, whose start main never saw. */
  processStartedAt: number | null
  /** Options on the command Orca started this process with. */
  launchSessionOptions?: Readonly<Record<string, SessionOptionValue>>
}

// Why not the binding origin: a split outranks a reattach there, but only an attach keeps a process.
function startedNewProcess(commit: TerminalSpawnCommit): boolean {
  return commit.isReattach !== true && commit.agentSessionEnsure?.disposition !== 'adopted'
}

/** Main's per-process facts about one PTY run, keyed by the incarnation they describe. */
export class TerminalRunFactsRegister {
  private readonly runsByPtyId = new Map<string, TerminalRunRecord>()
  // Why apart from the run record: input must count on a PTY main adopted without a commit.
  private readonly lastInputAtByPtyId = new Map<string, number>()
  private readonly textInputsByPtyId = new Map<string, { at: number; revision: number }>()
  private readonly lastDrivingInputAtByPtyId = new Map<string, number>()
  private readonly heldMailNoticeAtByPtyId = new Map<string, number>()
  private readonly typedMailNoticeByPtyId = new Map<string, string>()
  private readonly lastAttentionInputAtByPtyId = new Map<string, number>()
  private readonly lastTypedInputAtByPtyId = new Map<string, number>()
  private readonly typedInputRevisionByPtyId = new Map<string, number>()
  private readonly gjcSetupKeysByPtyId = new Map<string, number>()
  private readonly gjcNonSetupDrivingByPtyId = new Set<string>()
  private readonly personTypingByPtyId = new Set<string>()
  private readonly userOpenedByPtyId = new Set<string>()
  private readonly unattributedDraftSeenAtByPtyId = new Map<string, number>()
  private readonly pendingByPtyId = new Map<
    string,
    { incarnationId: string | null; firstInputAt: number | null; firstClientInputAt: number | null }
  >()
  private readonly inputListeners = new Set<(ptyId: string, now: number, data: string) => void>()

  /** Called on driving input from any client (not launch writes or replies); keep it cheap. */
  onInput(listener: (ptyId: string, now: number, data: string) => void): () => void {
    this.inputListeners.add(listener)
    return () => this.inputListeners.delete(listener)
  }

  reserveSpawnCommit(commit: TerminalSpawnCommit): void {
    if (!commit.incarnationId) {
      return
    }
    const pending = this.pendingByPtyId.get(commit.id)
    const prior =
      pending?.incarnationId === null || pending?.incarnationId === commit.incarnationId
        ? pending
        : null
    this.pendingByPtyId.set(commit.id, {
      incarnationId: commit.incarnationId,
      firstInputAt: prior?.firstInputAt ?? null,
      firstClientInputAt: prior?.firstClientInputAt ?? null
    })
  }

  discardSpawnCommit(commit: TerminalSpawnCommit): void {
    if (this.pendingByPtyId.get(commit.id)?.incarnationId === (commit.incarnationId ?? null)) {
      this.pendingByPtyId.delete(commit.id)
    }
  }

  /** Preserve facts on same-incarnation registration/reattach/adoption; only a different process resets them. */
  recordSpawnCommit(commit: TerminalSpawnCommit, expectedSourceBinding?: unknown): void {
    const incarnationId = commit.incarnationId ?? null
    const previous = this.runsByPtyId.get(commit.id)
    const pending = this.pendingByPtyId.get(commit.id)
    this.pendingByPtyId.delete(commit.id)
    if (incarnationId !== null && previous?.incarnationId === incarnationId) {
      return
    }
    const origin = spawnCommitBindingOrigin(commit, expectedSourceBinding)
    const sameProcess =
      origin === 'reattach' && (incarnationId === null || !previous?.incarnationId)
    if (!sameProcess) {
      this.lastInputAtByPtyId.delete(commit.id)
      this.textInputsByPtyId.delete(commit.id)
      this.lastDrivingInputAtByPtyId.delete(commit.id)
      this.heldMailNoticeAtByPtyId.delete(commit.id)
      this.typedMailNoticeByPtyId.delete(commit.id)
      this.lastTypedInputAtByPtyId.delete(commit.id)
      this.lastAttentionInputAtByPtyId.delete(commit.id)
      this.typedInputRevisionByPtyId.delete(commit.id)
      this.gjcSetupKeysByPtyId.delete(commit.id)
      this.gjcNonSetupDrivingByPtyId.delete(commit.id)
      this.personTypingByPtyId.delete(commit.id)
      this.userOpenedByPtyId.delete(commit.id)
      this.unattributedDraftSeenAtByPtyId.delete(commit.id)
    }
    const inputBeforeCommit = pending?.incarnationId === incarnationId ? pending : null
    this.runsByPtyId.set(commit.id, {
      incarnationId,
      spawnOrigin: origin === 'spawn' && commit.coldRestore !== undefined ? 'cold-restore' : origin,
      processStartedAt: sameProcess
        ? (previous?.processStartedAt ?? null)
        : startedNewProcess(commit)
          ? (commit.spawnRequestedAt ?? Date.now())
          : null,
      firstUserInputAt: sameProcess
        ? (previous?.firstUserInputAt ?? null)
        : (inputBeforeCommit?.firstInputAt ?? null),
      firstClientInputAt: sameProcess
        ? (previous?.firstClientInputAt ?? null)
        : (inputBeforeCommit?.firstClientInputAt ?? null)
    })
  }

  /** Record before provider write because exit input can end the process before return; filter replies even if mislabeled driving. */
  recordInput(
    ptyId: string,
    inputKind: TerminalInputKind,
    data: string,
    now = Date.now(),
    gjcSetupNavigation = false
  ): void {
    if (inputKind === 'query-reply' || isUntypedTerminalInput(data)) {
      return
    }
    this.lastInputAtByPtyId.set(ptyId, now)
    const isPointerReport = isTerminalPointerReportOnly(data)
    if (!isPointerReport) {
      const textInput = this.textInputsByPtyId.get(ptyId)
      if (textInput) {
        textInput.at = now
        textInput.revision++
      } else {
        this.textInputsByPtyId.set(ptyId, { at: now, revision: 1 })
      }
      // ESC CR is Shift+Enter, which starts a new line in the draft.
      if (inputKind === 'driving' && (!data.endsWith('\r') || data.endsWith('\x1b\r'))) {
        this.personTypingByPtyId.add(ptyId)
      } else {
        this.personTypingByPtyId.delete(ptyId)
      }
    }
    const run = this.runsByPtyId.get(ptyId)
    if (isDrivingInputKind(inputKind)) {
      if (!gjcSetupNavigation) {
        this.gjcNonSetupDrivingByPtyId.add(ptyId)
      }
      if (inputKind === 'driving') {
        this.lastDrivingInputAtByPtyId.set(ptyId, now)
        if (!isTerminalHoverOrWheelReportOnly(data)) {
          this.lastAttentionInputAtByPtyId.set(ptyId, now)
        }
        if (!isPointerReport) {
          this.lastTypedInputAtByPtyId.set(ptyId, now)
          this.typedInputRevisionByPtyId.set(ptyId, this.readTypedInputRevision(ptyId) + 1)
          if (gjcSetupNavigation) {
            this.gjcSetupKeysByPtyId.set(ptyId, (this.gjcSetupKeysByPtyId.get(ptyId) ?? 0) + 1)
          }
        }
      }
      for (const listener of this.inputListeners) {
        listener(ptyId, now, data)
      }
      const clientInputAt = inputKind === 'driving' ? now : null
      const pending = this.pendingByPtyId.get(ptyId)
      if (pending) {
        pending.firstInputAt ??= now
        pending.firstClientInputAt ??= clientInputAt
      } else if (!run) {
        this.pendingByPtyId.set(ptyId, {
          incarnationId: null,
          firstInputAt: now,
          firstClientInputAt: clientInputAt
        })
      }
      if (run) {
        run.firstUserInputAt ??= now
        run.firstClientInputAt ??= clientInputAt
      }
    }
  }

  /** The `driving` text just recorded came from a program such as the CLI, not from a person. */
  noteProgramInput(ptyId: string): void {
    this.personTypingByPtyId.delete(ptyId)
  }

  /** Whether a person typed the last text, and no Enter followed it. */
  isPersonTyping(ptyId: string): boolean {
    return this.personTypingByPtyId.has(ptyId)
  }

  /** Puts back what the last quit saved of `isPersonTyping`, for a process that outlived it. It is no
   *  driving input of this run, so mail still waits until that process's screen is restored. */
  restorePersonTyping(ptyId: string, incarnationId: string): void {
    const run = this.runsByPtyId.get(ptyId) ?? {
      incarnationId,
      spawnOrigin: 'reattach',
      processStartedAt: null,
      firstUserInputAt: null,
      firstClientInputAt: null
    }
    if (run.incarnationId !== incarnationId || this.textInputsByPtyId.has(ptyId)) {
      return
    }
    // The run names the process, so a commit for another one drops these.
    this.runsByPtyId.set(ptyId, run)
    // Older than any input this run sees; restored state is not a typed-input revision.
    this.textInputsByPtyId.set(ptyId, { at: 0, revision: 0 })
    this.lastTypedInputAtByPtyId.set(ptyId, 0)
    // Now, not 0: idle sleep and account switches spare only text newer than the agent's last turn.
    this.lastAttentionInputAtByPtyId.set(ptyId, Date.now())
    this.personTypingByPtyId.add(ptyId)
  }

  /** Attaches the launch options to the run main just committed for this incarnation. */
  noteLaunchSessionOptions(
    ptyId: string,
    incarnationId: string | null,
    values: Readonly<Record<string, SessionOptionValue>>
  ): void {
    const run = this.runsByPtyId.get(ptyId)
    if (run && run.incarnationId === incarnationId) {
      run.launchSessionOptions = values
    }
  }

  /** The options Orca launched this process with, only while no input has driven it (pointer
   *  reports included, as a click can pick in a TUI): after that they may no longer hold. */
  readUntypedLaunchSessionOptions(
    ptyId: string,
    incarnationId: string | null
  ): Readonly<Record<string, SessionOptionValue>> | undefined {
    const run = this.runsByPtyId.get(ptyId)
    const facts = this.read(ptyId, incarnationId)
    return run?.incarnationId === incarnationId &&
      facts.freshSpawn &&
      facts.firstUserInputAt === null &&
      !this.lastDrivingInputAtByPtyId.has(ptyId)
      ? run.launchSessionOptions
      : undefined
  }

  /** A client opened this PTY's tab by the user's act; a later process starts unopened. */
  recordUserOpen(ptyId: string): void {
    this.userOpenedByPtyId.add(ptyId)
  }

  wasOpenedByUser(ptyId: string): boolean {
    return this.userOpenedByPtyId.has(ptyId)
  }

  /** When input other than a terminal reply last reached the PTY's current process, launch writes
   *  included; null if none has. */
  readLastInputAt(ptyId: string): number | null {
    return this.lastInputAtByPtyId.get(ptyId) ?? null
  }

  /** Like readLastInputAt, but not pointer reports, which submit nothing to the program. */
  readLastTextInputAt(ptyId: string): number | null {
    return this.textInputsByPtyId.get(ptyId)?.at ?? null
  }

  readTextInputRevision(ptyId: string): number {
    return this.textInputsByPtyId.get(ptyId)?.revision ?? 0
  }

  /** Like readLastInputAt, but only `driving` input, so Orca's own launch and orchestration writes don't count. */
  readLastDrivingInputAt(ptyId: string): number | null {
    return this.lastDrivingInputAtByPtyId.get(ptyId) ?? null
  }

  /** Like readLastDrivingInputAt, but input that may have left a draft: clicks count, since they can
   *  paste or pick in a TUI; the pointer passing over or scrolling the pane doesn't. */
  readLastAttentionInputAt(ptyId: string): number | null {
    return this.lastAttentionInputAtByPtyId.get(ptyId) ?? null
  }

  /** A mailbox notice stayed in the composer after its Enters: its draft holds delivery as typing does. */
  noteHeldMailNotice(ptyId: string, now = Date.now()): void {
    this.heldMailNoticeAtByPtyId.set(ptyId, now)
  }

  readHeldMailNoticeAt(ptyId: string): number | null {
    return this.heldMailNoticeAtByPtyId.get(ptyId) ?? null
  }

  /** The last mailbox notice Orca typed; its delivery can end with no Enter and leave it in the box. */
  noteTypedMailNotice(ptyId: string, notice: string): void {
    this.typedMailNoticeByPtyId.set(ptyId, notice)
  }

  readTypedMailNotice(ptyId: string): string | null {
    return this.typedMailNoticeByPtyId.get(ptyId) ?? null
  }

  /** Like readLastDrivingInputAt, but only input that can change what the program reads as text:
   *  pointer reports (hover, clicks, wheel) don't count. */
  readLastTypedInputAt(ptyId: string): number | null {
    return this.lastTypedInputAtByPtyId.get(ptyId) ?? null
  }

  /** Monotonic count of typed (non-pointer) driving inputs on this PTY's current process. */
  readTypedInputRevision(ptyId: string): number {
    return this.typedInputRevisionByPtyId.get(ptyId) ?? 0
  }

  readGjcSetupKeyCount(ptyId: string): number {
    return this.gjcSetupKeysByPtyId.get(ptyId) ?? 0
  }

  hasGjcLaunchInput(ptyId: string, incarnationId: string | null): boolean {
    const typed = this.readTypedInputRevision(ptyId)
    const setupKeys = this.readGjcSetupKeyCount(ptyId)
    const run = this.read(ptyId, incarnationId)
    return (
      this.gjcNonSetupDrivingByPtyId.has(ptyId) ||
      typed !== setupKeys ||
      (run.firstUserInputAt !== null &&
        (setupKeys === 0 || run.firstClientInputAt !== run.firstUserInputAt))
    )
  }

  /** When a composer draft no recorded input explains was first seen, e.g. one typed before an Orca
   *  restart into a process main later attached to; null, and forgotten, while there is none. */
  noteUnattributedDraft(ptyId: string, present: boolean, now = Date.now()): number | null {
    if (!present) {
      this.unattributedDraftSeenAtByPtyId.delete(ptyId)
      return null
    }
    const seenAt = this.unattributedDraftSeenAtByPtyId.get(ptyId) ?? now
    this.unattributedDraftSeenAtByPtyId.set(ptyId, seenAt)
    return seenAt
  }

  /** A run main never saw committed reads as not fresh, which keeps today's close-on-exit. */
  read(ptyId: string, incarnationId: string | null | undefined): TerminalRunFacts {
    const run = this.runsByPtyId.get(ptyId)
    if (!run || (run.incarnationId && incarnationId && run.incarnationId !== incarnationId)) {
      return { freshSpawn: false, firstUserInputAt: null, firstClientInputAt: null }
    }
    return {
      freshSpawn: run.spawnOrigin === 'spawn' || run.spawnOrigin === 'split',
      firstUserInputAt: run.firstUserInputAt,
      firstClientInputAt: run.firstClientInputAt
    }
  }

  /** When the PTY's current process was started by main; null when main attached to it instead,
   *  so evidence older than that may still describe it. A run older than the PTY's live process
   *  only understates that start, so callers may omit the incarnation. */
  readProcessStartedAt(ptyId: string, incarnationId?: string | null): number | null {
    const run = this.runsByPtyId.get(ptyId)
    if (!run || (run.incarnationId && incarnationId && run.incarnationId !== incarnationId)) {
      return null
    }
    return run.processStartedAt
  }

  delete(ptyId: string): void {
    this.runsByPtyId.delete(ptyId)
    this.lastInputAtByPtyId.delete(ptyId)
    this.textInputsByPtyId.delete(ptyId)
    this.lastDrivingInputAtByPtyId.delete(ptyId)
    this.heldMailNoticeAtByPtyId.delete(ptyId)
    this.typedMailNoticeByPtyId.delete(ptyId)
    this.lastTypedInputAtByPtyId.delete(ptyId)
    this.lastAttentionInputAtByPtyId.delete(ptyId)
    this.typedInputRevisionByPtyId.delete(ptyId)
    this.gjcSetupKeysByPtyId.delete(ptyId)
    this.gjcNonSetupDrivingByPtyId.delete(ptyId)
    this.personTypingByPtyId.delete(ptyId)
    this.userOpenedByPtyId.delete(ptyId)
    this.unattributedDraftSeenAtByPtyId.delete(ptyId)
    this.pendingByPtyId.delete(ptyId)
  }
}
