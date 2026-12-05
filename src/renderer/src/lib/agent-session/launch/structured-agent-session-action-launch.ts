import { structuredAgentLabel } from './structured-agent-session-launch-label'
import { translate } from '@/i18n/i18n'
import { joinSentences } from '../../../../../shared/text/sentence-joining'
import { readStructuredChatTabSavedName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import {
  getStructuredLaunchStateBySessionId,
  publishStructuredLaunchChange
} from './structured-agent-session-launch-state-store'
import { focusTerminalTabSurface } from '../../../components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { insertUnifiedTabAfterAnchor } from '../../workspace/tabs/unified-tab-anchor-insertion'
import { useAppStore } from '@/store/index'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import {
  declinedTerminalCanOpen,
  openDeclinedStructuredLaunchTerminal
} from '@/lib/agent-session/launch/structured-agent-session-launch-admission'
import type { StructuredLaunchTerminal } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'
import { notifyHostDeclined } from '@/lib/agent-session/launch/structured-agent-session-launch-admission-notices'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { nativeChatComposerHasUserContent } from '@/components/native-chat/attachments/chips/native-chat-pending-attachment-cache'
import { StructuredAgentSessionCreateRefusalError } from '@/lib/agent-session/launch/structured-agent-session-launch-errors'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { StructuredAgentLaunchSettlement } from './continuation/structured-agent-launch-settlement'
import type { ProvisionalLaunchArgs } from '../structured-agent-session-provisional-tab'
import type { OpenedAgentSessionTab } from './pane/structured-agent-session-tab-open-through-layout-owner'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function openDeclinedTerminal(
  args: ProvisionalLaunchArgs,
  worktreeId: string,
  target: RuntimeClientTarget,
  activate?: false
): Promise<StructuredLaunchTerminal> | StructuredLaunchTerminal {
  if (args.onHostDeclined) {
    return args.onHostDeclined(target, activate)
  }
  const terminal = { ...args.declinedTerminal, ...(activate === false ? { activate } : {}) }
  return openDeclinedStructuredLaunchTerminal({
    plan: args.plan,
    worktreeId,
    ...(args.targetGroupId ? { targetGroupId: args.targetGroupId } : {}),
    terminal
  })
}

/** Explicit chats keep their input if admission fails; empty foreground actions can also open immediately. */
export function opensAtAction(args: ProvisionalLaunchArgs): boolean {
  const { plan } = args
  return (
    plan.requestedSurface === 'chat' ||
    (args.focusIntent !== undefined &&
      args.activate !== false &&
      !plan.resumeFrom &&
      !plan.forkFrom &&
      (!plan.prompt?.trim() || plan.promptDelivery === 'draft'))
  )
}

/** Prepare the replacement before relinquishing the source and its current composer content. */
export async function openTerminalForDeclinedChat(
  args: ProvisionalLaunchArgs,
  worktreeId: string,
  { executionHostId, target }: { executionHostId: ExecutionHostId; target: RuntimeClientTarget },
  tab: OpenedAgentSessionTab,
  settlement: StructuredAgentLaunchSettlement
): Promise<StructuredAgentLaunchSettlement> {
  if (
    args.plan.requestedSurface === 'chat' ||
    !declinedTerminalCanOpen(
      args.plan.agent,
      worktreeId,
      executionHostId,
      args.declinedOpensCallerSurface
    ) ||
    settlement.kind !== 'failed' ||
    !(settlement.error instanceof StructuredAgentSessionCreateRefusalError) ||
    settlement.error.code !== 'structured_agent_session_unsupported'
  ) {
    return settlement
  }
  const source = () =>
    (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).find(
      (candidate) => candidate.id === tab.id && candidate.entityId === tab.entityId
    )
  const launchState = getStructuredLaunchStateBySessionId(tab.entityId)
  if (!source() || launchState?.cancelled || args.hooks.signal?.aborted) {
    return settlement
  }
  const scopeKey = structuredAgentSessionDraftScopeKey(tab.entityId)
  const typed = nativeChatComposerHasUserContent(scopeKey)
  const attempt = launchState?.callers
  const terminal = await openDeclinedTerminal(args, worktreeId, target, false)
  const completed = terminal.completion
    ? await terminal.completion
    : {
        outcome: { status: terminal.opened ? 'created' : 'failed' },
        tabId: terminal.tabId
      }
  const ownsFailure = () =>
    launchState &&
    getStructuredLaunchStateBySessionId(tab.entityId) === launchState &&
    launchState.callers === attempt &&
    attempt?.outcome === 'failed' &&
    !launchState.cancelled
  const declined = () =>
    translate(
      'components.native-chat.structuredSessionHostDeclinedDescription',
      "This workspace can't run a {{value0}} chat.",
      { value0: structuredAgentLabel(args.plan.agent) }
    )
  // The visible chat is this launch's one failure surface, so its notice says what to do next.
  const recordCause = (causeText: string): void => {
    if (!source() || !launchState || !ownsFailure()) {
      return
    }
    launchState.failure = {
      ...(launchState.failure?.code === 'structured_agent_session_unsupported'
        ? launchState.failure
        : {}),
      kind: 'refused',
      code: 'structured_agent_session_unsupported',
      causeText
    }
    publishStructuredLaunchChange(launchState.intent.sessionId)
  }
  if (completed.outcome.status !== 'created') {
    if (terminal.refusal) {
      recordCause(joinSentences([declined(), terminal.refusal]))
    }
    return settlement
  }
  const state = useAppStore.getState()
  let current = source()
  let replacement = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === completed.tabId
  )
  recordCause(
    replacement
      ? declined()
      : translate(
          'components.native-chat.structuredSessionTerminalNotVisible',
          "Orca opened {{value0}} in a terminal, but couldn't show it here when the launch finished. Your chat draft was kept.",
          { value0: structuredAgentLabel(args.plan.agent) }
        )
  )
  if (!replacement) {
    return settlement
  }
  if (!current || args.hooks.signal?.aborted || !ownsFailure()) {
    notifyHostDeclined(args.plan.agent)
    return settlement
  }
  const replacementEntityId = replacement.entityId
  // Switch point: main places and pins the tab in one step; a pin sent alone would re-sort it.
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    await placeReplacementThroughMain(worktreeId, replacement, current)
  } else {
    placeReplacementAfterSource(worktreeId, replacement, current)
  }
  const placed = useAppStore.getState()
  current = source()
  replacement = (placed.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === completed.tabId && candidate.entityId === replacementEntityId
  )
  const group = (placed.groupsByWorktree[worktreeId] ?? []).find((g) => g.id === current?.groupId)
  if (
    !current ||
    !replacement ||
    !ownsFailure() ||
    args.hooks.signal?.aborted ||
    !group ||
    !group.tabOrder.includes(current.id) ||
    group.tabOrder.indexOf(replacement.id) !== group.tabOrder.indexOf(current.id) + 1 ||
    typed ||
    nativeChatComposerHasUserContent(scopeKey)
  ) {
    notifyHostDeclined(args.plan.agent, false)
    return settlement
  }
  const foreground =
    placed.activeWorktreeId === worktreeId &&
    placed.activeGroupIdByWorktree[worktreeId] === current.groupId &&
    group.activeTabId === current.id
  const chatName = readStructuredChatTabSavedName(current, placed)
  if (chatName !== null) {
    placed.setTabCustomTitle(replacement.entityId, chatName, { recordInteraction: false })
  }
  if (current.color !== null) {
    placed.setTabColor(replacement.entityId, current.color, { recordInteraction: false })
  }
  const showReplacement = (): void => {
    useAppStore.getState().setActiveTab(replacement.entityId)
    useAppStore.getState().activateTab(replacement.id)
    useAppStore.getState().setActiveTabType('terminal', worktreeId)
    focusTerminalTabSurface(replacement.id)
  }
  // Switch-on, main's close lands later and shows the group's active tab: make it the terminal.
  const showsFirst = foreground && ORCA_LAYOUT_OWNER_IS_MAIN
  if (showsFirst) {
    showReplacement()
  }
  placed.closeUnifiedTab(tab.id, { recordInteraction: false })
  if (foreground && !showsFirst) {
    showReplacement()
  }
  notifyHostDeclined(args.plan.agent)
  // The caller finds the terminal that replaced its chat by this tab.
  return { kind: 'terminal', ...(completed.tabId ? { tabId: completed.tabId } : {}) }
}

/** The terminal goes right after the declined chat, pinned as the chat is. */
function placeReplacementAfterSource(
  worktreeId: string,
  replacement: Tab,
  source: Tab,
  /** Main answered the move as today: pin this window's copy now, before the insert reads it. */
  layoutOwnerHandled = false
): void {
  const state = useAppStore.getState()
  state.moveUnifiedTabToGroup(replacement.id, source.groupId, {
    activate: false,
    recordInteraction: false
  })
  if (Boolean(source.isPinned) !== Boolean(replacement.isPinned)) {
    const setPinned = source.isPinned ? state.pinTab : state.unpinTab
    setPinned(replacement.id, { recordInteraction: false, layoutOwnerHandled })
  }
  insertUnifiedTabAfterAnchor(worktreeId, replacement.id, source.id)
}

/** One main move puts the terminal after the chat with the chat's pin; resolves once drawn. */
function placeReplacementThroughMain(
  worktreeId: string,
  replacement: Tab,
  source: Tab
): Promise<void> {
  const state = useAppStore.getState()
  const rows = new Set((state.unifiedTabsByWorktree[worktreeId] ?? []).map((tab) => tab.id))
  // Main's index counts only tabs it draws: a hidden launch slot has no row and is not in main.
  const order = (state.groupsByWorktree[worktreeId] ?? [])
    .find((group) => group.id === source.groupId)
    ?.tabOrder.filter((id) => id !== replacement.id && rows.has(id))
  return new Promise((resolve) => {
    const placeHere = (): void => {
      placeReplacementAfterSource(worktreeId, replacement, source, true)
      resolve()
    }
    const sent = sendLayoutCommandToOwner(
      worktreeId,
      {
        type: 'moveTab',
        tabId: replacement.id,
        toGroupId: source.groupId,
        index: (order?.indexOf(source.id) ?? -1) + 1,
        isPinned: Boolean(source.isPinned)
      },
      { apply: () => resolve(), asToday: placeHere, refused: () => resolve() }
    )
    if (!sent) {
      placeHere()
    }
  })
}
