import {
  buildAgentSessionRename,
  type AgentSessionRename
} from '../../../../shared/agent-launch/catalog/agent-session-rename-command'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  AgentSessionRenameHeld,
  writeAgentSessionRename,
  type AgentSessionRenameComposerReads,
  type AgentSessionRenamePane,
  type AgentSessionRenameWriter
} from './agent-session-rename-writes'

const RECHECK_FIRST_MS = 5_000
const RECHECK_MAX_MS = 60_000
// One rename reaches main by several routes within moments; a later rename to the same name is the user's again.
const DELIVERED_DUPLICATE_MS = 10_000

/** `never`: this host cannot type into the pane's agent. */
export type AgentSessionRenameReadiness = 'ready' | 'held' | 'never'

export type AgentSessionRenameDeps = AgentSessionRenameComposerReads & {
  isEnabled: () => boolean
  /** The tab's live terminal agent panes: no structured, ended or resume-only rows. */
  listTabAgentPanes: (tabId: string) => readonly AgentSessionRenamePane[]
  readReadiness: (pane: AgentSessionRenamePane) => Promise<AgentSessionRenameReadiness>
  /** Throws AgentSessionRenameHeld when the pane has no terminal to write to now. */
  openWriter: (pane: AgentSessionRenamePane) => AgentSessionRenameWriter
  /** Runs `recheck` once after `delayMs`; returns its cancel. */
  scheduleRecheck: (recheck: () => void, delayMs: number) => () => void
}

type Pending = {
  tabId: string
  pane: AgentSessionRenamePane
  rename: AgentSessionRename
  running: boolean
  rerun: boolean
  holds: number
  warned: boolean
  cancelRecheck: (() => void) | null
}

type Delivered = { agent: string; sessionId: string | null; name: string; at: number }

/** Orca → agent: a terminal tab the user named gives its sole agent that session name, typed into
 *  the agent's TUI at a safe moment. One pending rename per tab; the newest wins. */
export class AgentSessionRenameSync {
  private readonly pending = new Map<string, Pending>()
  private readonly delivered = new Map<string, Delivered>()
  private readonly inFlight = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: AgentSessionRenameDeps) {}

  /** The user named terminal tab `tabId`; a cleared name (null) leaves the agent's name alone. */
  tabRenamed(tabId: string, title: string | null): void {
    const panes = this.deps.isEnabled() ? this.deps.listTabAgentPanes(tabId) : []
    const pane = panes.length === 1 ? panes[0] : undefined
    const rename = pane ? buildAgentSessionRename(pane.agent, title) : null
    const current = this.pending.get(tabId)
    // The same rename from a second path (terminal.rename and setTabProps) keeps one delivery.
    if (pane && rename && current?.rename.text === rename.text && this.runsSession(current, pane)) {
      return
    }
    this.withdraw(tabId)
    const delivered = pane ? this.delivered.get(pane.paneKey) : undefined
    if (
      !pane ||
      !rename ||
      (delivered?.name === rename.name &&
        sameSession(delivered, pane) &&
        Date.now() - delivered.at < DELIVERED_DUPLICATE_MS)
    ) {
      return
    }
    const pending: Pending = {
      tabId,
      pane,
      rename,
      running: false,
      rerun: false,
      holds: 0,
      warned: false,
      cancelRecheck: null
    }
    this.pending.set(tabId, pending)
    void this.attempt(pending)
  }

  /** A hook row of `paneKey` changed: its agent may be idle, asleep, in another session, or gone. */
  paneChanged(paneKey: string): void {
    for (const pending of this.pending.values()) {
      if (pending.pane.paneKey === paneKey) {
        // Only timer rechecks back off; a busy turn's hook events must not stretch the next one.
        pending.holds = 0
        void this.attempt(pending)
      }
    }
    const delivered = this.delivered.get(paneKey)
    if (delivered) {
      const tabId = parsePaneKey(paneKey)?.tabId
      const pane = tabId
        ? this.deps.listTabAgentPanes(tabId).find((entry) => entry.paneKey === paneKey)
        : undefined
      if (!pane || !sameSession(delivered, pane)) {
        this.delivered.delete(paneKey)
      }
    }
  }

  /** The setting changed; turned off, it withdraws every pending rename. */
  settingChanged(): void {
    if (!this.deps.isEnabled()) {
      for (const pending of this.pending.values()) {
        pending.cancelRecheck?.()
      }
      this.pending.clear()
    }
  }

  private withdraw(tabId: string): void {
    const pending = this.pending.get(tabId)
    pending?.cancelRecheck?.()
    this.pending.delete(tabId)
  }

  private isCurrent(pending: Pending): boolean {
    return this.pending.get(pending.tabId) === pending && this.deps.isEnabled()
  }

  /** The tab's sole agent pane when it still runs the pending's session; adopts a session id reported since. */
  private solePane(pending: Pending): AgentSessionRenamePane | null {
    const panes = this.deps.listTabAgentPanes(pending.tabId)
    const pane = panes.length === 1 ? panes[0] : undefined
    if (!pane || !this.runsSession(pending, pane)) {
      return null
    }
    pending.pane = { ...pane, sessionId: pane.sessionId ?? pending.pane.sessionId }
    return pending.pane
  }

  private runsSession(pending: Pending, pane: AgentSessionRenamePane): boolean {
    const { paneKey, agent, sessionId } = pending.pane
    return (
      pane.paneKey === paneKey &&
      pane.agent === agent &&
      (sessionId === null || pane.sessionId === null || pane.sessionId === sessionId)
    )
  }

  private async attempt(pending: Pending): Promise<void> {
    if (pending.running) {
      pending.rerun = true
      return
    }
    pending.running = true
    pending.cancelRecheck?.()
    pending.cancelRecheck = null
    const { paneKey } = pending.pane
    let outcome: 'delivered' | 'held' | 'gone' = 'held'
    try {
      // A superseded rename still writing to this pane finishes first, so the two never interleave.
      for (let busy = this.inFlight.get(paneKey); busy; busy = this.inFlight.get(paneKey)) {
        await busy.catch(() => {})
      }
      const delivery = this.deliver(pending)
      this.inFlight.set(paneKey, delivery)
      try {
        outcome = await delivery
      } finally {
        if (this.inFlight.get(paneKey) === delivery) {
          this.inFlight.delete(paneKey)
        }
      }
    } catch (error) {
      if (!(error instanceof AgentSessionRenameHeld) && !pending.warned) {
        pending.warned = true
        console.warn(
          '[agent-session-rename] the session name was not sent:',
          error instanceof Error ? error.message : String(error)
        )
      }
    } finally {
      pending.running = false
    }
    if (outcome === 'delivered') {
      const { agent, sessionId } = pending.pane
      this.delivered.set(paneKey, { agent, sessionId, name: pending.rename.name, at: Date.now() })
    }
    if (this.pending.get(pending.tabId) !== pending) {
      return
    }
    if (outcome !== 'held') {
      this.pending.delete(pending.tabId)
    } else if (pending.rerun) {
      pending.rerun = false
      void this.attempt(pending)
    } else {
      const delayMs = Math.min(RECHECK_FIRST_MS * 2 ** pending.holds, RECHECK_MAX_MS)
      pending.holds += 1
      pending.cancelRecheck = this.deps.scheduleRecheck(() => {
        pending.cancelRecheck = null
        void this.attempt(pending)
      }, delayMs)
    }
  }

  private async deliver(pending: Pending): Promise<'delivered' | 'held' | 'gone'> {
    const pane = this.isCurrent(pending) ? this.solePane(pending) : null
    if (!pane) {
      return 'gone'
    }
    const readiness = await this.deps.readReadiness(pane)
    if (readiness !== 'ready') {
      return readiness === 'never' ? 'gone' : 'held'
    }
    const writer = this.deps.openWriter(pane)
    try {
      await writeAgentSessionRename(this.deps, writer, {
        rename: pending.rename,
        pane: () => pending.pane,
        isNewest: () => this.isCurrent(pending) && this.solePane(pending) !== null,
        isReady: async () => (await this.deps.readReadiness(pending.pane)) === 'ready',
        runsSession: () =>
          this.deps
            .listTabAgentPanes(pending.tabId)
            .some((entry) => this.runsSession(pending, entry)),
        // From here the agent's name is in motion; renaming back to the old one must send again.
        onFirstWrite: () => this.delivered.delete(pending.pane.paneKey)
      })
    } finally {
      writer.close()
    }
    return 'delivered'
  }
}

function sameSession(delivered: Delivered, pane: AgentSessionRenamePane): boolean {
  return delivered.agent === pane.agent && delivered.sessionId === pane.sessionId
}
