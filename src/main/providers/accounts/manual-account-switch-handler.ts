import {
  groupManualAccountSwitchBlocked,
  type ManualAccountSwitchAnswerParams,
  type ManualAccountSwitchAnswerResult,
  type ManualAccountSwitchCounts,
  type ManualAccountSwitchResult
} from '../../../shared/agent-accounts/manual-account-switch-types'
import {
  resolveAccountSwitchRunningSessions,
  retireLegacyAccountSwitchSettingsPatch
} from '../../../shared/settings/account-switch-running-sessions-migration'
import type { AutomaticAccountSwitchProvider } from '../../../shared/settings/host-owned-settings'
import {
  manualAccountSwitchKeepGuard,
  type KeptAccountChildGuard
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-outgrown-child'
import {
  DeferredPaneAccountMoveTracker,
  type SinglePaneMoveOutcome
} from '../../runtime/session-lifecycle/projection/single-pane-account-move'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from './automatic-switch-adapter'
import {
  collectManualSwitchPanes,
  emptyManualSwitchResult,
  executeManualSwitchMove,
  recoverAlreadyLimitedManualSessions,
  resolveLivePendingPanes,
  zeroManualSwitchCounts,
  type DeferredManualSwitchChat,
  type LiveManualSwitchChat,
  type ManualAccountSwitchHandlerDeps,
  type ManualAccountSwitchSelectionInput,
  type PendingManualSwitchAsk
} from './manual-account-switch-execute'

export type {
  LiveManualSwitchChat,
  ManualAccountSwitchHandlerDeps,
  ManualAccountSwitchSelectionInput
}

export class ManualAccountSwitchHandler {
  private seq = 0
  private readonly genByProvider = new Map<string, string>()
  private readonly pendingByProvider = new Map<
    AutomaticAccountSwitchProvider,
    PendingManualSwitchAsk
  >()
  private readonly deferredChats = new Map<string, DeferredManualSwitchChat>()
  private readonly keepGuard: KeptAccountChildGuard
  private readonly deferredPanes: DeferredPaneAccountMoveTracker

  constructor(private readonly deps: ManualAccountSwitchHandlerDeps) {
    this.keepGuard = deps.keepGuard ?? manualAccountSwitchKeepGuard
    this.deferredPanes = new DeferredPaneAccountMoveTracker(deps.paneMoveDeps, {
      holders: deps.holders,
      isGenerationCurrent: (p, g) =>
        this.genByProvider.get(p === 'opencode2' ? 'opencode' : p) === g,
      onSettled: (e, o) => deps.onLatePaneSettled?.(e.paneKey, o)
    })
  }

  isGenerationCurrent = (p: AutomaticAccountSwitchProvider, gen: string): boolean =>
    this.genByProvider.get(p) === gen
  notePtyExited = (ptyId: string): void => this.deferredPanes.notePtyExited(ptyId)
  onPaneSafeEdge = (paneKey: string): Promise<SinglePaneMoveOutcome | null> =>
    this.deferredPanes.onPaneSafeEdge(paneKey)
  noteChatClosed = (id: string): void => {
    this.keepGuard.release(id)
    this.deferredChats.delete(id)
  }
  onClientDisconnected = (initiatorId: string): void =>
    this.pendingByProvider.forEach(
      (p, k) => p.initiatorId === initiatorId && this.pendingByProvider.delete(k)
    )
  deferLimitedPane(input: {
    provider: AutomaticAccountSwitchProvider
    terminal: AutomaticSwitchTerminalAdapter
    pane: AutomaticSwitchTerminalPane
    targetAccount: string | null
  }): void {
    const generation = this.genByProvider.get(input.provider)
    if (generation && input.pane.session) {
      this.deferredPanes.defer({
        provider: input.provider,
        paneKey: input.pane.paneKey,
        ptyId: input.pane.pty.ptyId,
        incarnationId: input.pane.pty.incarnationId ?? null,
        sessionId: input.pane.session.id,
        targetAccount: input.targetAccount,
        generation,
        continueAfterLimit: true,
        terminal: input.terminal
      })
    }
  }

  async onChatSettled(sessionId: string): Promise<void> {
    const e = this.deferredChats.get(sessionId)
    if (!e) {
      return
    }
    const ok = () =>
      this.isGenerationCurrent(e.provider, e.generation) &&
      this.deps.currentHostAccount(e.provider) === e.target
    if (!ok() || !this.deps.isChatFenceLive(sessionId, e.fence)) {
      this.deferredChats.delete(sessionId)
      return
    }
    const outcome = await this.deps.releaseChatOffAccount(sessionId, ok)
    if (outcome !== 'deferred' && this.deferredChats.get(sessionId) === e) {
      this.deferredChats.delete(sessionId)
    }
  }

  async handleCommittedSelection(
    input: ManualAccountSwitchSelectionInput
  ): Promise<ManualAccountSwitchResult> {
    const { provider, previousAccountId, targetAccountId, targetLabel, mode, initiatorId } = input
    const generation = `${provider}:${++this.seq}`
    const noop = () => emptyManualSwitchResult(provider, generation, targetAccountId, targetLabel)
    if (provider === 'devin' || previousAccountId === targetAccountId) {
      return noop()
    }
    this.genByProvider.set(provider, generation)
    this.pendingByProvider.delete(provider)
    this.keepGuard.releaseProvider(provider)
    this.deferredPanes.supersede(provider, generation)
    this.deferredChats.forEach((e, id) => e.provider === provider && this.deferredChats.delete(id))
    const ok = () =>
      this.isGenerationCurrent(provider, generation) &&
      this.deps.currentHostAccount(provider) === targetAccountId
    const chats = await this.deps.listLiveOffAccountChats(provider, targetAccountId)
    const terminal = this.deps.terminalAdapter(provider)
    if (!ok()) {
      return noop()
    }
    const { limitedPanes, actionablePanes, blockedReasons } = await collectManualSwitchPanes(
      provider,
      targetAccountId,
      terminal,
      this.deps
    )
    if (!ok()) {
      return noop()
    }
    const limitedMoved = await recoverAlreadyLimitedManualSessions({
      provider,
      targetAccountId,
      chats,
      limitedPanes,
      terminal,
      keepGuard: this.keepGuard,
      recoverChat: this.deps.recoverAlreadyLimitedChat,
      recoverPane: this.deps.recoverAlreadyLimitedPane
    })
    if (!ok()) {
      return noop()
    }
    input.beforeDismissLimitFloor?.()
    const normalChats = chats.filter((c) => !c.isAlreadyLimited)
    const counts: ManualAccountSwitchCounts = {
      chats: normalChats.length,
      terminals: actionablePanes.length,
      workers:
        normalChats.filter((c) => c.isWorker).length +
        actionablePanes.filter((p) => p.isWorker).length
    }
    const total = counts.chats + counts.terminals
    const blocked = groupManualAccountSwitchBlocked(blockedReasons)
    const base = { provider, generation, targetAccountId, targetLabel, counts, limitedMoved }
    const keepChats = () =>
      normalChats.forEach((c) => this.keepGuard.keep(c.sessionId, c.fence, provider))
    if (mode === 'cli' || total === 0) {
      if (mode === 'cli') {
        keepChats()
      }
      return {
        ...base,
        decision: mode === 'cli' && total > 0 ? 'keep' : 'none',
        blocked,
        keptCount: (mode === 'cli' ? total : 0) + blockedReasons.length
      }
    }
    const pref = resolveAccountSwitchRunningSessions(this.deps.readRawSettings())
    if (pref === 'keep' || (pref === 'ask' && mode !== 'interactive')) {
      keepChats()
      return { ...base, decision: 'keep', blocked, keptCount: total + blockedReasons.length }
    }
    if (pref === 'move') {
      const exec = await this.runMove(
        provider,
        generation,
        targetAccountId,
        normalChats,
        actionablePanes,
        terminal
      )
      return {
        ...base,
        decision: 'move',
        blocked: groupManualAccountSwitchBlocked([...blockedReasons, ...exec.lateBlocked]),
        keptCount: blockedReasons.length + exec.lateBlocked.length
      }
    }
    keepChats()
    this.pendingByProvider.set(provider, {
      askId: generation,
      provider,
      generation,
      initiatorId,
      targetAccountId,
      chats: normalChats.map(({ sessionId, fence, isWorker }) => ({ sessionId, fence, isWorker })),
      panes: actionablePanes.map(({ pane, isWorker }) => ({
        paneKey: pane.paneKey,
        ptyId: pane.pty.ptyId,
        incarnationId: pane.pty.incarnationId ?? null,
        sessionId: pane.session!.id,
        isWorker
      }))
    })
    return {
      ...base,
      decision: 'ask',
      blocked,
      keptCount: total + blockedReasons.length,
      askId: generation
    }
  }

  async answerRunningSessions(
    params: ManualAccountSwitchAnswerParams,
    initiatorId: string
  ): Promise<ManualAccountSwitchAnswerResult> {
    const empty = {
      moved: zeroManualSwitchCounts(),
      deferred: zeroManualSwitchCounts(),
      blocked: []
    }
    const p = [...this.pendingByProvider.values()].find((x) => x.askId === params.askId)
    if (
      !p ||
      p.initiatorId !== initiatorId ||
      !this.isGenerationCurrent(p.provider, p.generation) ||
      this.deps.currentHostAccount(p.provider) !== p.targetAccountId
    ) {
      return { accepted: false, stale: true, ...empty }
    }
    this.pendingByProvider.delete(p.provider)
    let saved: { preferenceSaved: boolean } | Record<string, never> = {}
    if (params.remember) {
      try {
        this.deps.savePreference(retireLegacyAccountSwitchSettingsPatch(params.action))
        saved = { preferenceSaved: true }
      } catch {
        saved = { preferenceSaved: false }
      }
    }
    if (params.action === 'keep') {
      return { accepted: true, ...empty, ...saved }
    }
    const terminal = this.deps.terminalAdapter(p.provider)
    const exec = await this.runMove(
      p.provider,
      p.generation,
      p.targetAccountId,
      p.chats.filter((c) => this.deps.isChatFenceLive(c.sessionId, c.fence)),
      resolveLivePendingPanes(p.panes, terminal),
      terminal
    )
    return {
      accepted: true,
      moved: exec.moved,
      deferred: exec.deferred,
      blocked: groupManualAccountSwitchBlocked(exec.lateBlocked),
      ...saved
    }
  }

  private runMove(
    provider: AutomaticAccountSwitchProvider,
    generation: string,
    targetAccountId: string | null,
    chats: PendingManualSwitchAsk['chats'],
    panes: readonly { pane: AutomaticSwitchTerminalPane; isWorker: boolean }[],
    terminal: AutomaticSwitchTerminalAdapter | undefined
  ) {
    return executeManualSwitchMove({
      ...this.deps,
      provider,
      generation,
      targetAccountId,
      chats,
      panes,
      terminal,
      isCurrent: () =>
        this.isGenerationCurrent(provider, generation) &&
        this.deps.currentHostAccount(provider) === targetAccountId,
      keepGuard: this.keepGuard,
      deferredPanes: this.deferredPanes,
      deferredChats: this.deferredChats
    })
  }
}
