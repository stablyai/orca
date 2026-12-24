import type { AgentChatFocusTarget } from '../../../../../shared/agent-conversations/agent-chat-focus-target'
import { findTabByIdOrChatAlias } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import {
  currentWindowKey,
  ownerWindowKeyOfAgentSession,
  ownerWindowKeyOfTab
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  activateStructuredAgentSessionTab,
  findStructuredAgentSessionTab
} from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import {
  DEFAULT_MESSAGE_FOCUS_TIMEOUT_MS,
  requestAgentChatMessageFocus
} from '@/lib/agent-session/open/agent-chat-message-focus-target'
import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'

export type FocusAgentChatResult = {
  focused: boolean
  scrolledToMessage: boolean
  delegateToWindowKey?: string
  delegateTabId?: string
}

type ForegroundFocusSnapshot = {
  activeView: string
  creationSurfaceShown: boolean
  tabId: string
  worktreeId: string
  contentType: string
  entityId: string
  hostId: string | null
}

function resolveMessageScrollTimeoutMs(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined) {
    return DEFAULT_MESSAGE_FOCUS_TIMEOUT_MS
  }
  return Math.min(DEFAULT_MESSAGE_FOCUS_TIMEOUT_MS, Math.max(0, timeoutMs))
}

function captureForegroundFocusSnapshot(): ForegroundFocusSnapshot | null {
  const state = useAppStore.getState()
  const creationSurfaceShown = selectWorktreeCreationSurfaceShown(state)
  if (creationSurfaceShown) {
    return null
  }
  const frontTab = selectFrontTab(state)
  if (!frontTab) {
    return null
  }
  return {
    activeView: state.activeView,
    creationSurfaceShown,
    tabId: frontTab.id,
    worktreeId: frontTab.worktreeId,
    contentType: frontTab.contentType,
    entityId: frontTab.entityId,
    hostId: structuredAgentSessionOwnerForTab(state, frontTab)
  }
}

function isSameForegroundFocusSnapshot(
  expected: ForegroundFocusSnapshot | null,
  current: ForegroundFocusSnapshot | null
): boolean {
  return (
    expected !== null &&
    current !== null &&
    expected.activeView === current.activeView &&
    expected.creationSurfaceShown === current.creationSurfaceShown &&
    expected.tabId === current.tabId &&
    expected.worktreeId === current.worktreeId &&
    expected.contentType === current.contentType &&
    expected.entityId === current.entityId &&
    expected.hostId === current.hostId
  )
}

async function openClosedAgentChat(
  target: AgentChatFocusTarget,
  deadlineAt: number | undefined
): Promise<boolean> {
  const session = {
    structuredSession: { workspaceId: target.worktreeId, sessionId: target.sessionId }
  }
  if (deadlineAt === undefined) {
    return activateAiVaultStructuredSession(session)
  }
  const remainingMs = Math.max(0, deadlineAt - Date.now())
  if (remainingMs === 0) {
    return false
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const openDeps = sessionOpenDeps(controller.signal)
    // Leave deps.current unset so withChatOpenPickFence still guards same-workspace tab picks;
    // options.current enforces the timeout abort signal alongside it.
    const deps = openDeps ? { ...openDeps, current: undefined } : undefined
    const openPromise = activateAiVaultStructuredSession(session, {
      deps,
      current: () => !controller.signal.aborted,
      retry: () => activateAiVaultStructuredSession(session)
    })
    const aborted = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        void openPromise.catch(() => false)
        resolve(false)
      }, remainingMs)
    })
    const opened = await Promise.race([openPromise, aborted])
    return opened && !controller.signal.aborted
  } finally {
    clearTimeout(timer)
  }
}

/** Switches to the chat's workspace, focuses its native chat tab (opening it if closed), and
 *  optionally scrolls to and highlights `messageId`. When another window owns the chat, reports
 *  that owner back to main instead of firing a one-way cross-window select. */
export async function focusAgentChat(target: AgentChatFocusTarget): Promise<FocusAgentChatResult> {
  const state = useAppStore.getState()
  const openTab =
    findStructuredAgentSessionTab(state.unifiedTabsByWorktree, {
      workspaceId: target.worktreeId,
      sessionId: target.sessionId
    }) ?? findTabByIdOrChatAlias(state.unifiedTabsByWorktree[target.worktreeId], target.tabId)

  const openChatTab = openTab && openTab.contentType === 'agent-session' ? openTab : null
  const hostId =
    (openChatTab ? structuredAgentSessionOwnerForTab(state, openChatTab) : undefined) ??
    findKnownWorktreeById(state, target.worktreeId)?.hostId
  const ownerWindowKey = openChatTab
    ? ownerWindowKeyOfTab(target.worktreeId, openChatTab.id, hostId)
    : ownerWindowKeyOfAgentSession(target.worktreeId, target.sessionId, hostId)
  if (ownerWindowKey !== currentWindowKey()) {
    return {
      focused: false,
      scrolledToMessage: false,
      delegateToWindowKey: ownerWindowKey,
      ...(openChatTab ? { delegateTabId: openChatTab.id } : {})
    }
  }

  const deadlineAt =
    target.timeoutMs === undefined ? undefined : Date.now() + Math.max(0, target.timeoutMs)

  let focused = false
  if (openChatTab) {
    const activated = activateAndRevealWorkspace(
      target.worktreeId,
      hostId ? { executionHostId: hostId } : undefined
    )
    if (activated !== false) {
      focused = activateStructuredAgentSessionTab({
        worktreeId: target.worktreeId,
        tabId: openChatTab.id,
        sessionId: target.sessionId,
        flashPane: true
      })
    }
  } else {
    focused = await openClosedAgentChat(target, deadlineAt)
  }

  if (!focused) {
    return { focused: false, scrolledToMessage: false }
  }
  const activatedSnapshot = captureForegroundFocusSnapshot()
  const remainingTimeoutMs =
    deadlineAt === undefined ? undefined : Math.max(0, deadlineAt - Date.now())
  const scrollTimeoutMs = resolveMessageScrollTimeoutMs(remainingTimeoutMs)
  if (!target.messageId || scrollTimeoutMs <= 0) {
    return { focused: true, scrolledToMessage: false }
  }
  const pendingScroll = requestAgentChatMessageFocus(
    target.sessionId,
    target.messageId,
    scrollTimeoutMs
  )
  const scrolledToMessage = await pendingScroll.promise
  if (!isSameForegroundFocusSnapshot(activatedSnapshot, captureForegroundFocusSnapshot())) {
    return { focused: false, scrolledToMessage: false }
  }
  return { focused: true, scrolledToMessage }
}
