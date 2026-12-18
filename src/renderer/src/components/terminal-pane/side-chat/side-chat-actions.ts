import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { translate } from '@/i18n/i18n'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useAppStore } from '@/store'
import { TOGGLE_TERMINAL_PANE_EXPAND_EVENT } from '@/constants/terminal'
import type { AppState } from '@/store/types'
import {
  findSideChatBySide,
  findSideChatForParent,
  isSideChatPending,
  noteSideChatSplitFailed,
  registerSideChat,
  unregisterSideChat
} from '@/lib/agent-session/side-chat/side-chat-registry'
import { mintStablePaneId } from '@/lib/pane-manager/pane-layout/mint-stable-pane-id'
import { getAiVaultResumePlatform } from '@/lib/agent-session/resume/history/ai-vault-resume-platform'
import { resolveAiVaultResumeStartupShell } from '@/lib/agent-session/resume/history/ai-vault-resume-shell'
import { resolveAiVaultResumeHostShell } from '../../../../../shared/ai-vault/resume/ai-vault-resume-host-startup'
import {
  isSideChatAgent,
  isSideChatProviderSession
} from '../../../../../shared/agent-launch/side-chat/side-chat'
import {
  buildSideChatStartup,
  sideChatParentSession
} from '../../../../../shared/agent-launch/side-chat/side-chat-startup'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { dispatchTerminalPaneSplitRequest } from '../layout/split/terminal-pane-split-request-routing'
import {
  splitPaneFirstSize,
  splitPaneInMain,
  splitServerPane,
  type SplitInMainRequest
} from '../layout/split/terminal-pane-split-in-main'

type SideChatPaneArgs = {
  manager: PaneManager
  pane: ManagedPane
  tabId: string
  worktreeId: string
}

type StatusState = Pick<AppState, 'agentStatusByPaneKey'>

function paneStatus(
  tabId: string,
  leafId: string,
  state: StatusState = useAppStore.getState()
): AgentStatusEntry | undefined {
  return state.agentStatusByPaneKey.get(makePaneKey(tabId, leafId))
}

function isSideChatPane(tabId: string, leafId: string, state?: StatusState): boolean {
  if (findSideChatBySide(tabId, leafId) !== null) {
    return true
  }
  const status = paneStatus(tabId, leafId, state)
  return isSideChatProviderSession(status?.agentType, status?.providerSession)
}

/** 'open' on Claude and omp panes, 'return' on a side chat, null elsewhere. */
export type SideChatMenuMode = 'open' | 'return' | null

export function sideChatMenuMode(
  state: StatusState,
  tabId: string,
  leafId: string
): SideChatMenuMode {
  if (isSideChatPane(tabId, leafId, state)) {
    return findSideChatBySide(tabId, leafId) ? 'return' : null
  }
  // Shown before the first prompt too, so the action can explain why it must wait.
  return isSideChatAgent(paneStatus(tabId, leafId, state)?.agentType) ? 'open' : null
}

/** An expanded pane hides its siblings, so neither the side chat nor its parent would show. */
function collapseExpandedPane(manager: PaneManager, tabId: string): void {
  const leafId = useAppStore.getState().terminalLayoutsByTabId[tabId]?.expandedLeafId
  const paneId = leafId ? manager.getNumericIdForLeaf(leafId) : null
  if (paneId === null) {
    return
  }
  // The expand toggle acts on the active pane.
  manager.setActivePane(paneId, { focus: false })
  window.dispatchEvent(new CustomEvent(TOGGLE_TERMINAL_PANE_EXPAND_EVENT, { detail: { tabId } }))
}

export function focusLeaf(manager: PaneManager, leafId: string): ManagedPane | null {
  const paneId = manager.getNumericIdForLeaf(leafId)
  if (paneId === null) {
    return null
  }
  manager.setActivePane(paneId, { focus: true })
  return manager.getPanes().find((candidate) => candidate.id === paneId) ?? null
}

/** Codex-style side chat: an ephemeral fork of the pane's agent conversation, split beside it. Calling it again switches between the two. */
export function toggleSideChatFromPane(
  args: SideChatPaneArgs & { draftPrompt?: string | null }
): void {
  const { manager, pane, tabId, worktreeId } = args
  collapseExpandedPane(manager, tabId)
  const asSide = findSideChatBySide(tabId, pane.leafId)
  if (asSide) {
    focusLeaf(manager, asSide.parentLeafId)
    return
  }
  if (isSideChatPane(tabId, pane.leafId)) {
    toast.error(
      translate(
        'components.sideChat.nested',
        'A side chat cannot open another side chat. Return to the main chat first.'
      )
    )
    return
  }
  const existing = findSideChatForParent(tabId, pane.leafId)
  if (existing) {
    const sidePane = focusLeaf(manager, existing.sideLeafId)
    if (sidePane) {
      if (args.draftPrompt?.trim()) {
        sidePane.terminal.paste(args.draftPrompt)
      }
      return
    }
    // Main is still drawing it, or keeps it to show a failed start; asking again must not fork a second one.
    if (isSideChatPending(existing)) {
      if (args.draftPrompt?.trim()) {
        toast.info(
          translate(
            'components.sideChat.stillOpening',
            'Side chat is still opening. Try again in a moment.'
          )
        )
      }
      return
    }
    // Main refused the split and drew no pane.
    unregisterSideChat(existing)
  }

  const status = paneStatus(tabId, pane.leafId)
  if (!status || !sideChatParentSession(status)) {
    toast.error(
      translate(
        'components.sideChat.notStarted',
        'Side chat is available once this conversation has started. Send a message first, then try again.'
      )
    )
    return
  }
  const state = useAppStore.getState()
  const host = resolveAiVaultResumeHostShell({
    session: { codexHome: null },
    workspacePlatform: getAiVaultResumePlatform(state, worktreeId),
    localLiveShell: (platform) => resolveAiVaultResumeStartupShell({ state, worktreeId, platform })
  })
  const startup = buildSideChatStartup({
    parent: status,
    launchConfig: state.getAgentLaunchConfigForStatusEntry(status),
    sideChatId: createBrowserUuid(),
    host,
    settings: state.settings,
    draftPrompt: args.draftPrompt
  })
  if (!startup) {
    toast.error(
      translate('components.sideChat.unavailable', 'This conversation cannot open a side chat.')
    )
    return
  }
  if ('refused' in startup) {
    toast.error(
      translate(
        'components.sideChat.unreadablePermissions',
        "Side chat can't confirm that this conversation's launch command would start it as a private copy with no more access than the main chat, so it didn't open."
      )
    )
    return
  }
  const sideLeafId = mintStablePaneId()
  const sideChat = {
    tabId,
    worktreeId,
    parentLeafId: pane.leafId,
    sideLeafId,
    parentSessionId: status.providerSession?.id ?? ''
  }
  registerSideChat(sideChat)
  const request: SplitInMainRequest = {
    worktreeId,
    tabId,
    sourceLeafId: pane.leafId,
    direction: 'vertical',
    // Claude's command enters the parent's folder itself; omp starts where its parent pane is.
    inheritCwd: {},
    initialSize: splitPaneFirstSize(pane.terminal, 'vertical'),
    command: startup.command,
    ...(startup.env ? { env: startup.env } : {}),
    newLeafId: sideLeafId,
    telemetry: { source: 'context_menu' },
    // A refusal that left no pane lets the next request start a new side chat.
    onFailed: () => noteSideChatSplitFailed(sideChat)
  }
  // Main starts the side pane and its frame draws it; a window-owned workspace splits here.
  const splitInWindow = (): void => {
    dispatchTerminalPaneSplitRequest({
      tabId,
      worktreeId,
      paneRuntimeId: pane.id,
      sourceLeafId: pane.leafId,
      direction: 'vertical',
      command: startup.command,
      ...(startup.env ? { env: startup.env } : {}),
      newLeafId: sideLeafId,
      telemetrySource: 'context_menu'
    })
    // The window splits synchronously; no pane means no mounted tab took the request.
    if (manager.getNumericIdForLeaf(sideLeafId) === null) {
      unregisterSideChat(sideChat)
    }
  }
  if (!splitPaneInMain(request, splitInWindow) && !splitServerPane(request)) {
    splitInWindow()
  }
}

/** Quote the selection into the side chat's prompt, like Codex's "ask in side chat". */
function buildSideChatSelectionDraft(selection: string): string | null {
  const lines = selection.replace(/\r\n?/g, '\n').trim().split('\n')
  if (lines.length === 0 || lines[0] === '') {
    return null
  }
  return `${lines.map((line) => `> ${line}`).join('\n')}\n\n`
}

/** Read lazily by the open menu, so building it during render touches no pane refs. */
export type SideChatMenuActions = {
  sideChatMode: () => SideChatMenuMode
  menuPaneHasSelection: () => boolean
  onToggleSideChat: () => void
  onAskInSideChat: () => void
}

export function useSideChatMenuActions(args: {
  managerRef: React.RefObject<PaneManager | null>
  resolveMenuPane: () => ManagedPane | null
  tabId: string
  worktreeId: string
}): SideChatMenuActions {
  const { managerRef, resolveMenuPane, tabId, worktreeId } = args
  const run = useCallback(
    (draftFor: (pane: ManagedPane) => string | null): void => {
      const manager = managerRef.current
      const pane = resolveMenuPane()
      if (manager && pane) {
        toggleSideChatFromPane({ manager, pane, tabId, worktreeId, draftPrompt: draftFor(pane) })
      }
    },
    [managerRef, resolveMenuPane, tabId, worktreeId]
  )
  return useMemo(
    () => ({
      sideChatMode: () => {
        const pane = resolveMenuPane()
        return pane ? sideChatMenuMode(useAppStore.getState(), tabId, pane.leafId) : null
      },
      menuPaneHasSelection: () => resolveMenuPane()?.terminal.hasSelection() ?? false,
      onToggleSideChat: () => run(() => null),
      onAskInSideChat: () =>
        run((pane) => buildSideChatSelectionDraft(pane.terminal.getSelection()))
    }),
    [resolveMenuPane, run, tabId]
  )
}
