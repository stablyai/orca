import { randomUUID } from 'node:crypto'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  AGENT_SIGN_IN_ERRORS,
  type AgentSignInRequest,
  type AgentSignInResult
} from '../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  type CompletedOutputScreen,
  fitCompletedOutput,
  type TerminalCompletedOutput
} from '../../shared/terminal/pty/launch/terminal-completed-output'
import type { PtyProgramLaunch } from '../../shared/terminal/pty/launch/pty-program-launch'
import { type AgentSignInSettings, prepareAgentSignInRecipe } from './agent-sign-in-recipe'
import { SignInPreparationSlot } from './sign-in-preparation-slot'

export type AgentSignInCompleted = TerminalCompletedOutput & { exitCode: number }

/** One pane and the one PTY incarnation it ran; a late exit of any other incarnation is ignored. */
type PaneRecord = {
  agent: string
  /** The resolved account the login lands in, set once preparation names it. */
  accountIdentity: string | null
  accountHome: string | null
  worktreeId: string
  tabId: string
  leafId: string
  ptyId: string
  incarnationId: string | null
  /** Settles when the create does; joined by a retry of a lost reply and by a repeated click. */
  creation: Promise<AgentSignInResult> | null
  committed: boolean
  exit: { code: number; incarnationId: string | null } | null
  /** Settles once the exited pane's last screen is captured. */
  capture: Promise<void> | null
  completed: AgentSignInCompleted | null
  releaseModel: (() => void) | null
  stopObserving: (() => void) | null
}

export type AgentSignInWorkspace = { id: string; runsProgramsHere: boolean }

/** What the sign-in panes need from the runtime that hosts them. */
export type AgentSignInHost = {
  resolveWorkspace(selector: string, signal?: AbortSignal): Promise<AgentSignInWorkspace>
  /** Identity of the PTY owner a fresh spawn would use now; null when it can't run a program. */
  programSpawnOwner(): string | null
  getSettings(): AgentSignInSettings
  resolveAccountHome(agent: string): Promise<AgentSessionAccountHome>
  /** Codex's home as that read finds it, with its disk checks off the main thread. */
  resolveCodexAccountHome(): Promise<string>
  mintPtyId(worktreeId: string): string
  /** Creates the pane; a program that already ended still yields its finished pane. */
  startProgramPane(input: {
    worktreeId: string
    tabId: string
    leafId: string
    ptyId: string
    title: string
    targetGroupId?: string
    focused: boolean
    program: PtyProgramLaunch
    env: Record<string, string>
    envToDelete: string[]
  }): Promise<{ tabId: string; incarnationId: string | null }>
  /** Shows an existing pane (live or finished) in the caller's view. */
  revealPane(
    record: { worktreeId: string; tabId: string; leafId: string; ptyId: string; title: string },
    focused: boolean
  ): Promise<void>
  /** The tab is in a viewer's layout, or its process still runs while that layout catches up;
   *  false once the pane runs another process (Restart opened a shell there). */
  paneExists(pane: { worktreeId: string; tabId: string; leafId: string; ptyId: string }): boolean
  /** Keeps the PTY's screen model through its exit until released. */
  holdModelThroughExit(ptyId: string): () => void
  /** Each exit of the PTY, including one before the create replied. */
  observeExit(
    ptyId: string,
    onExit: (code: number, incarnationId: string | null) => void
  ): () => void
  readModel(ptyId: string, scrollbackRows: number): Promise<CompletedOutputScreen | null>
  /** One account-status read for this provider's account where the provider has one. */
  refreshAccountStatus(agent: string, accountHome: string | null): void
}

function signInTitle(agent: string): string {
  const entry = agentSessionSetupFor(agent)
  const name = entry ? (TUI_AGENT_DISPLAY_NAMES[entry.agent] ?? entry.agent) : agent
  return `Sign in to ${name}`
}

/**
 * One sign-in pane per host, agent and resolved account. A click reveals that pane while it runs
 * or after it finished; closing it frees the account for a new login. A retry of a lost reply only
 * looks up its click and never starts anything. Records live in memory: output never reaches disk.
 */
export class AgentSignInPanes {
  /** Clicks still preparing, by agent and requested account, so a second click joins its first. */
  private readonly preparing = new Map<string, PaneRecord>()
  private readonly byAccount = new Map<string, PaneRecord>()
  private readonly byMutation = new Map<string, PaneRecord>()
  private readonly byPtyId = new Map<string, PaneRecord>()
  private readonly slot = new SignInPreparationSlot()

  constructor(private readonly host: AgentSignInHost) {}

  /** A finished sign-in pane's last screen and exit code; null for a live or unknown one. */
  completedOutput(ptyId: string): AgentSignInCompleted | null {
    const record = this.byPtyId.get(ptyId)
    return record && this.isCurrent(record) ? record.completed : null
  }

  /** The same, waiting for a capture already underway, so a viewer of a just-ended pane gets it. */
  async settledCompletedOutput(ptyId: string): Promise<AgentSignInCompleted | null> {
    const record = this.byPtyId.get(ptyId)
    if (!record || !this.isCurrent(record)) {
      return null
    }
    await record.capture
    return record.completed
  }

  /** Whether `ptyId` is a current sign-in pane, which stays open after its program ends. */
  ownsPane(ptyId: string): boolean {
    return this.byPtyId.has(ptyId)
  }

  async signIn(
    selector: string,
    request: AgentSignInRequest,
    caller: { clientId?: string; signal?: AbortSignal; focused: boolean }
  ): Promise<AgentSignInResult | { outcome: 'terminal' }> {
    const workspace = await this.host.resolveWorkspace(selector, caller.signal)
    const mutationKey = `${caller.clientId ?? 'local'}\0${workspace.id}\0${request.mutationId}`
    if (request.retry) {
      return this.recover(mutationKey, caller.focused)
    }
    const agent = agentSessionSetupFor(request.agent)?.agent ?? request.agent
    const requestKey = `${agent}\0${request.account ?? ''}`
    const inFlight = this.preparing.get(requestKey)
    if (inFlight) {
      this.byMutation.set(mutationKey, inFlight)
      return this.join(inFlight, caller.focused)
    }
    const owner = workspace.runsProgramsHere ? this.host.programSpawnOwner() : null
    if (owner === null) {
      // SSH, WSL and older terminal hosts keep the typed login command.
      return { outcome: 'terminal' }
    }
    const record: PaneRecord = {
      agent,
      accountIdentity: null,
      accountHome: null,
      worktreeId: workspace.id,
      tabId: randomUUID(),
      leafId: randomUUID(),
      ptyId: this.host.mintPtyId(workspace.id),
      incarnationId: null,
      creation: null,
      committed: false,
      exit: null,
      capture: null,
      completed: null,
      releaseModel: null,
      stopObserving: null
    }
    this.preparing.set(requestKey, record)
    this.byMutation.set(mutationKey, record)
    const creation = this.create(record, request, owner, caller, mutationKey)
    record.creation = creation
    void creation.then(
      () => this.settleCreation(requestKey, record),
      () => this.settleCreation(requestKey, record)
    )
    return creation
  }

  private settleCreation(requestKey: string, record: PaneRecord): void {
    record.creation = null
    if (this.preparing.get(requestKey) === record) {
      this.preparing.delete(requestKey)
    }
  }

  private async create(
    record: PaneRecord,
    request: AgentSignInRequest,
    owner: string,
    caller: { signal?: AbortSignal; focused: boolean },
    mutationKey: string
  ): Promise<AgentSignInResult> {
    try {
      const recipe = await this.slot.run(caller.signal, (operation) =>
        prepareAgentSignInRecipe({
          agent: request.agent,
          account: request.account,
          remote: request.remote,
          settings: this.host.getSettings(),
          resolveAccountHome: (agent) => this.host.resolveAccountHome(agent),
          resolveCodexAccountHome: () => this.host.resolveCodexAccountHome(),
          operation
        })
      )
      // One pane per resolved account: another click that lands in it reveals that pane.
      const current = this.byAccount.get(recipe.accountIdentity)
      if (current && this.isCurrent(current)) {
        this.forget(record)
        this.byMutation.set(mutationKey, current)
        return await this.join(current, caller.focused)
      }
      record.accountIdentity = recipe.accountIdentity
      record.accountHome = recipe.accountHome
      this.byAccount.set(recipe.accountIdentity, record)
      // The route was chosen before preparation; a different owner now would get another start.
      if (this.host.programSpawnOwner() !== owner) {
        throw new Error(AGENT_SIGN_IN_ERRORS.hostChanged)
      }
      // Cancel stops a sign-in only before its process starts; after that a disconnect just
      // detaches, and the pane stays for a retry or another viewer to find.
      caller.signal?.throwIfAborted()
      this.watch(record)
      const started = await this.host.startProgramPane({
        worktreeId: record.worktreeId,
        tabId: record.tabId,
        leafId: record.leafId,
        ptyId: record.ptyId,
        title: signInTitle(request.agent),
        ...(request.targetGroupId ? { targetGroupId: request.targetGroupId } : {}),
        focused: caller.focused,
        program: recipe.program,
        env: recipe.env,
        envToDelete: recipe.envToDelete
      })
      record.tabId = started.tabId
      record.incarnationId = started.incarnationId
      if (record.exit && !this.ownIncarnation(record, record.exit.incarnationId)) {
        record.exit = null
      }
      record.committed = true
      return {
        outcome: 'started',
        worktreeId: record.worktreeId,
        tabId: record.tabId,
        leafId: record.leafId,
        ptyId: record.ptyId
      }
    } catch (error) {
      this.forget(record)
      throw error
    }
  }

  private ownIncarnation(record: PaneRecord, incarnationId: string | null): boolean {
    return record.incarnationId === null || incarnationId === null
      ? true
      : record.incarnationId === incarnationId
  }

  /** From before the spawn, so an exit before the create replies still keeps its screen. */
  private watch(record: PaneRecord): void {
    this.byPtyId.set(record.ptyId, record)
    record.releaseModel = this.host.holdModelThroughExit(record.ptyId)
    record.stopObserving = this.host.observeExit(record.ptyId, (code, incarnationId) => {
      if (record.exit || !this.ownIncarnation(record, incarnationId)) {
        return
      }
      record.exit = { code, incarnationId }
      record.capture = this.captureCompleted(record).catch((error: unknown) => {
        console.warn('[sign-in] could not keep the finished sign-in screen:', error)
      })
    })
  }

  private async captureCompleted(record: PaneRecord): Promise<void> {
    const exit = record.exit
    if (!exit) {
      return
    }
    try {
      const output = await fitCompletedOutput((rows) => this.host.readModel(record.ptyId, rows))
      record.completed = {
        ...(output ?? { data: '', cols: 80, rows: 24, truncated: false }),
        exitCode: exit.code
      }
    } finally {
      record.releaseModel?.()
      record.releaseModel = null
    }
    // Process status is the pane's overlay; whether the account is now signed in is read apart.
    this.host.refreshAccountStatus(record.agent, record.accountHome)
  }

  private async recover(mutationKey: string, focused: boolean): Promise<AgentSignInResult> {
    const record = this.byMutation.get(mutationKey)
    if (!record || !this.isCurrent(record)) {
      throw new Error(AGENT_SIGN_IN_ERRORS.gone)
    }
    return this.join(record, focused)
  }

  private async join(record: PaneRecord, focused: boolean): Promise<AgentSignInResult> {
    if (record.creation) {
      const created = await record.creation
      return { ...created, outcome: 'revealed' }
    }
    await this.host.revealPane({ ...record, title: signInTitle(record.agent) }, focused)
    return {
      outcome: 'revealed',
      worktreeId: record.worktreeId,
      tabId: record.tabId,
      leafId: record.leafId,
      ptyId: record.ptyId
    }
  }

  /** A committed pane is current while its tab is open; closing the tab ends it for every viewer. */
  private isCurrent(record: PaneRecord): boolean {
    if (!record.committed || this.host.paneExists(record)) {
      return true
    }
    this.forget(record)
    return false
  }

  private forget(record: PaneRecord): void {
    if (record.accountIdentity && this.byAccount.get(record.accountIdentity) === record) {
      this.byAccount.delete(record.accountIdentity)
    }
    if (this.byPtyId.get(record.ptyId) === record) {
      this.byPtyId.delete(record.ptyId)
    }
    for (const [mutation, other] of this.byMutation) {
      if (other === record) {
        this.byMutation.delete(mutation)
      }
    }
    record.stopObserving?.()
    record.stopObserving = null
    record.releaseModel?.()
    record.releaseModel = null
  }
}
