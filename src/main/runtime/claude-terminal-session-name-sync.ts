import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import * as claudeName from '../claude/transcripts/claude-terminal-session-name'
import type { OrcaRuntimeWithTerminalWorkerRestartResume } from './construction/orca-runtime-terminal-worker-restart-resume'
import type { RuntimeStore } from './construction/runtime-store-contract'
import { createLaunchedAgentWriteGuard } from './terminal/wait/launched-agent-write-guard'

export type ClaudeTerminalSessionNameSyncDeps = {
  isEnabled: () => boolean
  listRows: () => readonly claudeName.ClaudeTerminalStatusRow[]
  /** The pane's Claude transcript, from its newest hook-reported provider session. */
  readTranscriptPath: (paneKey: string) => string | null
  getHandle: (paneKey: string) => string | null
  /** Resolves true once the composer is at rest and empty; false when the wait gave up. */
  waitForEmptyComposer: (handle: string, signal: AbortSignal) => Promise<boolean>
  /** The composer's current text, or undefined when it shows none. */
  readComposerDraft: (handle: string) => Promise<string | undefined>
  /** `beforeEachWrite` runs at every write boundary; it throws to stop the command there. */
  sendCommand: (
    handle: string,
    text: string,
    signal: AbortSignal,
    beforeEachWrite: () => Promise<void>
  ) => Promise<void>
  renameTab: (handle: string, name: string) => Promise<void>
  readCustomTitle: (transcriptPath: string) => Promise<string | null>
}

type PendingRename = { name: string; abort: AbortController }
type PaneState = {
  agreed?: string
  pending?: PendingRename
  latest?: PendingRename
  unconfirmedTitle?: string
  lastTitleName?: string
  lastTranscriptPath?: string
}

const STALE = 'claude_session_name_sync_stale'
const COMPOSER_BUSY = 'claude_composer_busy'
const CLAUDE_RENAME_HOLD_MS = 10 * 60_000
const CLAUDE_RENAME_RECHECK_MS = 5_000

/** Mirrors a terminal tab's name and the Claude Code session name (`/rename`) both ways, on the execution host. */
export class ClaudeTerminalSessionNameSync {
  private readonly panes = new Map<string, PaneState>()
  private readonly tabRenameGenerations = new Map<string, number>()

  constructor(private readonly deps: ClaudeTerminalSessionNameSyncDeps) {}

  /** Orca → Claude: the tab was given `title` by the user, a phone or the CLI. */
  tabRenamed(tabId: string, title: string | null): void {
    this.tabRenameGenerations.set(tabId, this.tabRenameGeneration(tabId) + 1)
    const name = this.deps.isEnabled() ? claudeName.normalizeClaudeSessionName(title) : null
    const paneKey = name ? claudeName.soleClaudePaneForTab(this.deps.listRows(), tabId) : null
    if (!name || !paneKey) {
      this.withdrawTabRenames(tabId)
      return
    }
    this.renameSession(paneKey, name)
  }

  /** Claude → Orca: Claude retitled its window; a matching transcript `/rename` names the tab. */
  observeTitle(paneKey: string, title: string): void {
    this.syncTranscriptPath(paneKey)
    const pane = this.pane(paneKey)
    const shown = claudeName.claudeTitleName(title)
    if (!this.deps.isEnabled()) {
      if (shown !== pane.agreed) {
        pane.agreed = undefined
      }
      if (shown !== pane.lastTitleName) {
        pane.lastTitleName = undefined
        pane.unconfirmedTitle = undefined
      }
      return
    }
    if (pane.lastTitleName !== shown) {
      pane.lastTitleName = shown
      void this.confirmTitle(paneKey, title)
    }
  }

  /** A turn boundary may come with the transcript a just-renamed session had not written yet. */
  observeTurnChange(paneKey: string): void {
    this.syncTranscriptPath(paneKey)
    const title = this.panes.get(paneKey)?.unconfirmedTitle
    if (title !== undefined && this.deps.isEnabled()) {
      void this.confirmTitle(paneKey, title)
    }
  }

  /** A PTY reset or pane teardown: drop all per-pane state so a fresh session starts clean. */
  resetPane(paneKey: string): void {
    const pane = this.panes.get(paneKey)
    pane?.pending?.abort.abort()
    pane?.latest?.abort.abort()
    this.panes.delete(paneKey)
  }

  private pane(paneKey: string): PaneState {
    const state = this.panes.get(paneKey) ?? {}
    this.panes.set(paneKey, state)
    return state
  }

  private withdrawTabRenames(tabId: string): void {
    for (const [paneKey, pane] of this.panes) {
      if (parsePaneKey(paneKey)?.tabId === tabId) {
        pane.pending?.abort.abort()
        pane.pending = undefined
        pane.latest = undefined
        pane.agreed = undefined
      }
    }
  }

  private syncTranscriptPath(paneKey: string): string | null {
    const path = this.deps.readTranscriptPath(paneKey)
    if (!path) {
      return null
    }
    const pane = this.pane(paneKey)
    if (pane.lastTranscriptPath && pane.lastTranscriptPath !== path) {
      pane.agreed = undefined
      pane.unconfirmedTitle = undefined
      pane.lastTitleName = undefined
    }
    pane.lastTranscriptPath = path
    return path
  }

  private canCommit(paneKey: string): boolean {
    const tabId = parsePaneKey(paneKey)?.tabId
    return (
      this.deps.isEnabled() &&
      !!tabId &&
      claudeName.soleClaudePaneForTab(this.deps.listRows(), tabId) === paneKey
    )
  }

  private renameSession(paneKey: string, name: string): void {
    this.syncTranscriptPath(paneKey)
    const pane = this.pane(paneKey)
    if (pane.pending?.name === name || (!pane.pending && pane.agreed === name)) {
      return
    }
    pane.pending?.abort.abort()
    const rename = { name, abort: new AbortController() }
    pane.pending = rename
    pane.latest = rename
    void this.deliver(paneKey, pane, rename).finally(() => {
      if (pane.pending === rename) {
        pane.pending = undefined
      }
      if (pane.latest === rename) {
        pane.latest = undefined
      }
    })
  }

  private async deliver(paneKey: string, pane: PaneState, rename: PendingRename): Promise<void> {
    const handle = this.deps.getHandle(paneKey)
    if (!handle) {
      return
    }
    try {
      if (
        !(await this.deps.waitForEmptyComposer(handle, rename.abort.signal)) ||
        rename.abort.signal.aborted ||
        !this.canCommit(paneKey)
      ) {
        return
      }
      pane.agreed = rename.name
      if (pane.pending === rename) {
        pane.pending = undefined
      }
      await this.deps.sendCommand(
        handle,
        claudeName.claudeRenameCommand(rename.name),
        rename.abort.signal,
        this.writeCheck(handle, paneKey, pane, rename)
      )
    } catch (error) {
      if (rename.abort.signal.aborted) {
        return
      }
      if (pane.agreed === rename.name) {
        pane.agreed = undefined
      }
      const code = describe(error)
      if (code === COMPOSER_BUSY && pane.latest === rename) {
        this.renameSession(paneKey, rename.name)
      } else if (!claudeName.isExpectedClaudeRenameRefusal(code)) {
        console.warn('[claude-session-name] /rename was not delivered:', code)
      }
    }
  }

  private tabRenameGeneration(tabId: string | undefined): number {
    return (tabId && this.tabRenameGenerations.get(tabId)) || 0
  }

  private writeCheck(
    handle: string,
    paneKey: string,
    pane: PaneState,
    rename: PendingRename
  ): () => Promise<void> {
    let pasted = false
    const isStale = (): boolean =>
      rename.abort.signal.aborted || pane.latest !== rename || !this.canCommit(paneKey)
    return async () => {
      if (!pasted && isStale()) {
        throw new Error(STALE)
      }
      const draft = await this.deps.readComposerDraft(handle)
      if (!pasted && isStale()) {
        throw new Error(STALE)
      }
      claudeName.verifyClaudeRenameDraft(draft, rename.name, pasted)
      pasted = true
    }
  }

  private async confirmTitle(paneKey: string, title: string): Promise<void> {
    const tabId = parsePaneKey(paneKey)?.tabId
    const generation = this.tabRenameGeneration(tabId)
    const transcriptPath = this.syncTranscriptPath(paneKey)
    const pane = this.pane(paneKey)
    if (!transcriptPath) {
      pane.unconfirmedTitle = title
      return
    }
    const isStillCurrent = (): boolean =>
      this.panes.get(paneKey) === pane &&
      pane.lastTranscriptPath === transcriptPath &&
      pane.lastTitleName === claudeName.claudeTitleName(title) &&
      this.tabRenameGeneration(tabId) === generation
    const name = await this.deps.readCustomTitle(transcriptPath).catch(() => null)
    if (!isStillCurrent()) {
      return
    }
    if (!name || !claudeName.claudeTitleShowsName(title, name)) {
      pane.unconfirmedTitle = title
      return
    }
    pane.unconfirmedTitle = undefined
    if (!this.canCommit(paneKey) || pane.agreed === name || pane.pending?.name === name) {
      return
    }
    pane.pending?.abort.abort()
    pane.pending = undefined
    pane.latest = undefined
    const handle = this.deps.getHandle(paneKey)
    if (!handle) {
      return
    }
    pane.agreed = name
    try {
      await this.deps.renameTab(handle, name)
    } catch (error) {
      if (pane.agreed === name) {
        pane.agreed = undefined
      }
      if (isStillCurrent()) {
        pane.unconfirmedTitle = title
      }
      console.warn('[claude-session-name] the tab was not renamed:', describe(error))
    }
  }
}

export function createRuntimeClaudeSessionNameSync(
  runtime: OrcaRuntimeWithTerminalWorkerRestartResume,
  store: RuntimeStore | null
): ClaudeTerminalSessionNameSync {
  const readComposerDraft = async (handle: string): Promise<string | undefined> =>
    (await runtime.readTerminal(handle, { screen: true, limit: 1 })).draft
  return new ClaudeTerminalSessionNameSync({
    isEnabled: () => store?.getSettings().claudeSessionNameSync !== false,
    listRows: () => runtime.getAgentStatusSnapshotFn?.() ?? [],
    readTranscriptPath: (paneKey) =>
      claudeName.newestClaudeTranscriptPath(runtime.getAgentStatusRowsForPane(paneKey)),
    getHandle: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey),
    waitForEmptyComposer: async (handle, signal) => {
      const deadline = Date.now() + CLAUDE_RENAME_HOLD_MS
      while (!signal.aborted && Date.now() < deadline) {
        const wait = await runtime.waitForTerminal(handle, {
          condition: 'tui-idle',
          timeoutMs: Math.max(1, deadline - Date.now()),
          signal
        })
        if (wait.satisfied && !(await readComposerDraft(handle))) {
          return true
        }
        await new Promise((resolve) => setTimeout(resolve, CLAUDE_RENAME_RECHECK_MS).unref?.())
      }
      return false
    },
    readComposerDraft,
    sendCommand: async (handle, text, signal, beforeEachWrite) => {
      const guard = createLaunchedAgentWriteGuard(runtime, 'claude')
      try {
        await runtime.sendTerminalAgentPrompt(handle, text, {
          inputKind: 'driving',
          beforeWrite: async (ptyId) => {
            await guard.beforeWrite(ptyId)
            await beforeEachWrite()
          },
          acceptQueued: true,
          observationTimeoutMs: 0,
          signal
        })
      } finally {
        guard.dispose()
      }
    },
    renameTab: (handle, name) => runtime.renameTerminal(handle, name).then(() => {}),
    readCustomTitle: claudeName.readClaudeTranscriptCustomTitle
  })
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
