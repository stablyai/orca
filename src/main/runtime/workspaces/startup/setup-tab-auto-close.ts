import { createSetupCompletionScanner } from '../../orchestration/workers/launch/setup-completion-signal'

export type SetupAutoCloseHooks = {
  isSetupAutoCloseEnabled?: () => boolean
  armSetupAutoClose?: (ptyId: string, token: string, options: { handle: string }) => void
}

export type SetupTabAutoCloseHost = {
  /** Read live, so turning the setting off mid-setup keeps the tab. */
  isEnabled: () => boolean
  subscribeToData: (ptyId: string, listener: (data: string) => void) => () => void
  readRecentOutput: (ptyId: string) => string | undefined
  /** The user typed into the terminal, so the tab is theirs now. */
  hasUserDrivenInput: (ptyId: string) => boolean
  /** main started this process itself (a spawn or split commit), not a reattach, adoption or cold restore. */
  isFreshProcess: (ptyId: string) => boolean
  /** The process now registered under the id, which a respawn can replace. */
  incarnationOf: (ptyId: string) => string | null | undefined
  /** Calls `listener` on driving input from any client. */
  onUserInput: (listener: (ptyId: string) => void) => void
  /** Applies the tab guards (pinned, split, alone) and closes the tab; it may refuse. */
  closeSetupTab: (ptyId: string) => Promise<unknown>
}

type ArmOptions = {
  /** The Setup's terminal handle, which a late `waitForSetupTerminalCompletion` may still name. */
  handle?: string
  /** Called with the handle once its Setup finished with exit 0, before the tab closes. */
  onSucceeded?: (handle: string) => void
  /** Only a process main started counts: the spawn commit lands after registration, so this is read at the marker. */
  requireFresh?: boolean
}

type PendingFreshSettlement = {
  exitCode: number | null
  incarnation: string | null | undefined
  options: ArmOptions
  onMatched?: () => void
}

const MAX_EXPECTED_WORKTREES = 32
const MAX_EXPECTED_PER_WORKTREE = 8

/**
 * Closes a Setup tab once its observed setup prints exit 0. It never reads or clears the token
 * map a worker's `waitForSetupTerminalCompletion` reads, so it cannot starve that waiter.
 */
export class SetupTabAutoClose {
  private readonly armed = new Map<string, (() => void)[]>()
  // Terminals watched only because they might print a handed-out token, by token.
  private readonly candidates = new Map<string, Map<string, () => void>>()
  // Tokens a host handed a renderer that will spawn the Setup itself, by workspace.
  private readonly expected = new Map<string, Set<string>>()
  // Markers seen between PTY registration and its spawn commit, held until `freshSpawn` is known.
  private readonly pendingFresh = new Map<string, PendingFreshSettlement>()

  constructor(private readonly host: SetupTabAutoCloseHost) {
    host.onUserInput((ptyId) => this.forget(ptyId))
  }

  /** Watches a Setup terminal the host just spawned. */
  arm(ptyId: string, completionToken: string, options: ArmOptions = {}): void {
    if (!this.host.isEnabled()) {
      return
    }
    this.watch(ptyId, completionToken, options)
  }

  /** The host handed `completionToken` to a renderer that starts the Setup; its PTY is not known yet. */
  expect(worktreeId: string, completionToken: string): void {
    if (!this.host.isEnabled()) {
      return
    }
    const tokens = this.expected.get(worktreeId) ?? new Set<string>()
    this.expected.delete(worktreeId)
    tokens.add(completionToken)
    for (const oldest of tokens) {
      if (tokens.size <= MAX_EXPECTED_PER_WORKTREE) {
        break
      }
      tokens.delete(oldest)
      this.releaseCandidates(oldest)
    }
    this.expected.set(worktreeId, tokens)
    for (const [oldest, evicted] of this.expected) {
      if (this.expected.size <= MAX_EXPECTED_WORKTREES) {
        break
      }
      this.expected.delete(oldest)
      for (const token of evicted) {
        this.releaseCandidates(token)
      }
    }
  }

  /** A registered PTY: if main started it and it prints an expected token's marker, it is that workspace's Setup. */
  adoptRegisteredPty(ptyId: string, worktreeId: string): void {
    const tokens = this.expected.get(worktreeId)
    if (!tokens?.size || !this.host.isEnabled() || this.armed.has(ptyId)) {
      return
    }
    for (const token of tokens) {
      const candidates = this.candidates.get(token) ?? new Map<string, () => void>()
      this.candidates.set(token, candidates)
      const release = this.watch(ptyId, token, { requireFresh: true }, () =>
        this.consumeExpected(worktreeId, token, ptyId)
      )
      // A replayed marker may have settled this Setup, and its token, already.
      if (this.armed.has(ptyId)) {
        candidates.set(ptyId, release)
      } else {
        return
      }
    }
  }

  /** Resolves a completion line that arrived between PTY registration and its spawn commit. */
  noteSpawnCommitted(ptyId: string): void {
    const pending = this.pendingFresh.get(ptyId)
    if (!pending) {
      return
    }
    this.pendingFresh.delete(ptyId)
    const replaced = pending.incarnation && pending.incarnation !== this.host.incarnationOf(ptyId)
    if (replaced || !this.host.isFreshProcess(ptyId)) {
      return
    }
    pending.onMatched?.()
    this.settle(ptyId, pending.exitCode, pending.options)
  }

  forget(ptyId: string): void {
    this.pendingFresh.delete(ptyId)
    for (const release of this.armed.get(ptyId) ?? []) {
      release()
    }
    this.armed.delete(ptyId)
    for (const candidates of this.candidates.values()) {
      candidates.delete(ptyId)
    }
  }

  /** Stops the other terminals' search for a token that was printed or given up on. */
  private releaseCandidates(token: string, printedBy?: string): void {
    const candidates = this.candidates.get(token)
    this.candidates.delete(token)
    for (const [ptyId, release] of candidates ?? []) {
      if (ptyId === printedBy) {
        continue
      }
      release()
      const rest = (this.armed.get(ptyId) ?? []).filter((entry) => entry !== release)
      if (rest.length > 0) {
        this.armed.set(ptyId, rest)
      } else {
        this.armed.delete(ptyId)
      }
    }
  }

  private consumeExpected(worktreeId: string, token: string, printedBy: string): void {
    this.releaseCandidates(token, printedBy)
    const tokens = this.expected.get(worktreeId)
    tokens?.delete(token)
    if (tokens?.size === 0) {
      this.expected.delete(worktreeId)
    }
  }

  private watch(
    ptyId: string,
    completionToken: string,
    options: ArmOptions,
    onMatched?: () => void
  ): () => void {
    const scanner = createSetupCompletionScanner(completionToken, (exitCode) => {
      if (options.requireFresh && !this.host.isFreshProcess(ptyId)) {
        if (!this.pendingFresh.has(ptyId)) {
          this.pendingFresh.set(ptyId, {
            exitCode,
            incarnation: this.host.incarnationOf(ptyId),
            options,
            onMatched
          })
        }
        return
      }
      onMatched?.()
      this.settle(ptyId, exitCode, options)
    })
    const releases = this.armed.get(ptyId) ?? []
    const release = this.host.subscribeToData(ptyId, scanner.scan)
    releases.push(release)
    this.armed.set(ptyId, releases)
    // Setup can finish before this subscribes, on fast local worktrees.
    const replay = this.host.readRecentOutput(ptyId)
    if (replay) {
      scanner.scan(replay)
    }
    return release
  }

  private settle(ptyId: string, exitCode: number | null, options: ArmOptions): void {
    // Two watchers on one PTY can see the same line; the first one settles.
    if (!this.armed.has(ptyId)) {
      return
    }
    this.forget(ptyId)
    if (exitCode !== 0) {
      return
    }
    if (options.handle) {
      options.onSucceeded?.(options.handle)
    }
    if (!this.host.isEnabled() || this.host.hasUserDrivenInput(ptyId)) {
      return
    }
    void this.host.closeSetupTab(ptyId).catch((error: unknown) => {
      console.warn('[setup-auto-close] could not close the Setup tab:', error)
    })
  }
}
