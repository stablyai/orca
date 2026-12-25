import { OrcaRuntimeWithSerializeMainTerminalBuffer } from './terminal-buffer-operations'
import { readScreenClearingBlockedTail } from '../wait/blocked-tail-screen-clear'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { TerminalHandleLeaves } from '../identity/terminal-handle-leaves'
import { RuntimeKittyFileReader } from '../../files/paths/runtime-kitty-file-reader'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { resolveRemotePaneTerminalHandle } from '../surface/remote-layout-subscription-pool'
import { PtyHookRows } from '../query/pty-hook-rows'
import { TrustedTerminalScreens } from './trusted-terminal-screens'
import { AntigravityMailGuard } from '../wait/antigravity-mail-guard'
import { RestoredAgentDialogs } from '../wait/restored-agent-dialogs'
import { UnsentComposerText } from '../input/unsent-composer-text'
import { TerminalInputHolds } from '../wait/terminal-input-holds'
import { PtyPaneKeys } from '../identity/pty-pane-keys'
import { TuiIdleHookTurns } from '../wait/tui-idle-hook-turns'

export abstract class OrcaRuntimeWithTerminalScreenGuards extends OrcaRuntimeWithSerializeMainTerminalBuffer {
  readonly kittyFiles = new RuntimeKittyFileReader({
    resolveLiveLeafForHandle: (handle) => this.resolveLiveLeafForHandle(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getWslDistro: (ptyId) => this.wslDistroByPtyId.get(ptyId),
    resolveWorkspaceSelector: (selector) => this.resolveWorkspaceSelector(selector),
    fileRead: (ptyId, request, result) =>
      this.headlessTerminals.get(ptyId)?.placeholderImages.fileRead(request, result)
  })

  private readonly terminalHandleLeaves = new TerminalHandleLeaves({
    getRecord: (handle) => this.handles.get(handle),
    getLeaf: (tabId, leafId) => this.leaves.get(this.getLeafKey(tabId, leafId)),
    repairHandle: (handle, context) => void this.getLivePtyForHandle(handle, context),
    isSleptLeafBinding: (handle, leaf) => this.sleptLeafHandles.isSleptBinding(handle, leaf)
  })

  resolveLeafForHandle(handle: string): { ptyId: string | null } | null {
    return this.terminalHandleLeaves.resolve(handle)
  }

  resolveLiveLeafForHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): { ptyId: string | null } | null {
    return this.terminalHandleLeaves.resolveLive(handle, context)
  }

  protected resolveRemotePaneTerminalHandle(ptyId: string) {
    return resolveRemotePaneTerminalHandle(
      {
        pty: this.ptysById.get(ptyId),
        verdictStatus: this.getPtyLivenessVerdict(ptyId)?.status,
        issueHandle: (pty) => this.issuePtyHandle(pty),
        resolveLiveLeafPtyId: (handle) => this.resolveLiveLeafForHandle(handle)?.ptyId
      },
      ptyId
    )
  }

  protected readonly ptyPaneKeys = new PtyPaneKeys({
    getPaneKey: (ptyId) => this.paneOfPty(this.ptysById.get(ptyId)).paneKey,
    getRestoredAuthority: (ptyId) => this.restoredOrchestrationAuthorityByPtyId.get(ptyId),
    getLeaves: (ptyId) => this.getLeavesForPty(ptyId),
    getHandles: (ptyId) => this.getExistingTerminalHandlesForPtyId(ptyId),
    getSessionRows: (handle) => this.getAgentProviderSessionRowsForPaneFn?.('', handle) ?? [],
    makeLeafPaneKey: (leaf) => this.makeRuntimePaneKey(leaf)
  })

  protected readonly ptyHookRows = new PtyHookRows(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getHandles: (ptyId) => this.getExistingTerminalHandlesForPtyId(ptyId),
      getPaneKeyForHandle: (handle) => this.getPaneKeyForTerminalHandle(handle),
      getPaneReader: () => this.getAgentStatusSnapshotForPaneFn,
      readPublicRows: (paneKey, handle) => this.publicPaneStatusFn?.(paneKey, handle),
      readAll: () => this.getAgentStatusSnapshotFn?.()
    },
    this.ptyPaneKeys
  )

  protected readonly trustedScreens = new TrustedTerminalScreens(
    {
      getModel: (ptyId) => this.headlessTerminals.get(ptyId),
      prefersProvider: (ptyId) => this.providerSnapshotPreferredPtys.has(ptyId),
      isHydrating: (ptyId) => this.headlessHydrationState.get(ptyId) === 'pending',
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      getLifecycleGeneration: (ptyId) => this.getPtyLifecycleGeneration(ptyId),
      isMailGuardTarget: (ptyId) => this.antigravityMailGuard.isTarget(ptyId)
    },
    this.terminalScreens
  )

  protected readonly antigravityMailGuard = new AntigravityMailGuard(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getRecipientAgent: (ptyId) => this.getMailRecipientAgent(ptyId),
      getDisplayTitle: (ptyId) => this.terminalTitles.display(ptyId),
      getRespawnedAt: (ptyId) => this.agentPromptLifecycles.explicitStatusFloor(ptyId),
      prefersProvider: (ptyId) => this.providerSnapshotPreferredPtys.has(ptyId),
      isHydrating: (ptyId) => this.headlessHydrationState.get(ptyId) === 'pending'
    },
    this.ptyHookRows,
    this.trustedScreens
  )

  protected readonly restoredAgentDialogs = new RestoredAgentDialogs(
    {
      prefersProvider: (ptyId) => this.providerSnapshotPreferredPtys.has(ptyId),
      readWaitScreen: (ptyId) => this.readCurrentTerminalWaitScreen(ptyId)
    },
    this.ptyHookRows,
    this.terminalScreens,
    this.trustedScreens
  )

  protected readonly unsentComposerText = new UnsentComposerText(
    {
      hasModel: (ptyId) => this.headlessTerminals.has(ptyId),
      prefersProvider: (ptyId) => this.providerSnapshotPreferredPtys.has(ptyId),
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      getPaneAgent: (ptyId) => this.getPaneTerminalAgent(ptyId),
      getLastDrivingInputAt: (ptyId) => this.terminalRunFacts.readLastDrivingInputAt(ptyId)
    },
    this.terminalScreens,
    this.trustedScreens,
    this.antigravityMailGuard
  )

  protected readonly terminalInputHolds = new TerminalInputHolds(
    {
      getRecipientAgent: (ptyId) => this.getMailRecipientAgent(ptyId),
      hasOpenApproval: (paneKey) => this.hasOpenApproval(paneKey),
      getRespawnedAt: (ptyId) => this.agentPromptLifecycles.explicitStatusFloor(ptyId)
    },
    this.ptyPaneKeys,
    this.ptyHookRows,
    this.terminalScreens,
    this.trustedScreens,
    this.antigravityMailGuard,
    this.terminalRunFacts
  )

  protected readonly tuiIdleHookTurns = new TuiIdleHookTurns(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getHandle: (ptyId) => this.handleByPtyId.get(ptyId),
      getRespawnedAt: (ptyId) => this.agentPromptLifecycles.explicitStatusFloor(ptyId),
      getLastInputAt: (ptyId) => this.terminalRunFacts.readLastInputAt(ptyId),
      getLifecycle: (ptyId) => this.agentPromptLifecycles.get(ptyId),
      getStatusSnapshot: (handle, ptyId) => this.terminalAgentStatus.getSnapshot(handle, ptyId)
    },
    this.ptyHookRows
  )

  protected hasOpenApproval(_paneKey?: string): boolean {
    return false
  }

  async clearTerminalBuffer(handle: string): Promise<{ handle: string; cleared: boolean }> {
    const leaf = this.resolveLeafForHandle(handle)
    if (!leaf?.ptyId) {
      throw new Error('terminal_not_found')
    }
    // Clear is a UI action, not shell input; clear renderer/provider and headless history before mobile snapshots.
    await this.ptyController?.clearBuffer?.(leaf.ptyId)
    await this.clearHeadlessTerminalBuffer(leaf.ptyId)
    // A phone must not resume onto the scrollback it showed before the clear.
    this.resetPublishedTerminalOutputCoverage(leaf.ptyId)
    return { handle, cleared: true }
  }

  async resetTerminalInputModes(handle: string): Promise<{ handle: string; reset: boolean }> {
    const leaf = this.resolveLeafForHandle(handle)
    if (!leaf?.ptyId) {
      throw new Error('terminal_not_found')
    }
    await this.ptyController?.resetInputModes?.(leaf.ptyId)
    await this.resetHeadlessTerminalInputModes(leaf.ptyId)
    return { handle, reset: true }
  }

  /** The caught-up screen when it proves the tail's blocked text was erased in place (#24187, #55072). */
  protected readScreenClearingBlockedTailForPty(ptyId: string, tailText: string): string | null {
    return readScreenClearingBlockedTail({
      agent: () => this.getPaneAgentForTuiIdle(ptyId),
      readScreen: () => this.terminalScreens.readCaughtUpRuled(ptyId),
      tailText,
      clearStamp: () => this.waitBlockedChecks.clearStamp(ptyId)
    })
  }

  protected abstract getExistingTerminalHandlesForPtyId(ptyId: string): string[]
  protected abstract getMailRecipientAgent(ptyId: string): TerminalAgent | null

  /** Unsent text shown right now; false while the screen is behind its output. */
  composerHoldsUnsentText(ptyId: string): boolean {
    return this.unsentComposerText.isHeld(ptyId)
  }

  readUnsentText(ptyId: string): Promise<boolean | null> {
    return this.unsentComposerText.read(ptyId)
  }
}
