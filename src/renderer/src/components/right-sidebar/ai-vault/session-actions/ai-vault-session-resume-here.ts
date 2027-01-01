import { admitStructuredAgentSession } from '@/lib/agent-session/structured-agent-session-busy'
import { useAppStore } from '@/store/index'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import {
  activateAiVaultStructuredSession,
  openDesktopStructuredSession
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { watchChatOpenIntent, type ChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { insertUnifiedTabAfterAnchor } from '@/lib/workspace/tabs/unified-tab-anchor-insertion'

import { worktreeIdsShareCheckout } from '#shared/worktree/id'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  captureNativeChatComposerFocusIntent,
  requestNativeChatComposerFocus
} from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { translate } from '@/i18n/i18n'
import { agentLabel } from '#shared/ai-vault/session-display/ai-vault-session-filters'
import { aiVaultHistoryAgents } from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultAgent, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { adoptsCliConversations } from '#shared/agent-session/view/structured-agent-cli-conversation-adoption'
import type { CliConversationRowAgent } from '#shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { structuredLaunchConversationOwner } from '@/lib/agent-session/launch/structured-agent-session-launch-failure'
import { resumeAiVaultSessionInNewChat } from '@/lib/agent-session/resume/history/ai-vault-session-resume-in-chat-launch'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { AiVaultSessionRowChatActions } from './ai-vault-session-chat-action'

/** The chat `/resume` was typed in; a picked row's conversation takes its place. */
export type AiVaultResumeHere = {
  tabId: string
  workspaceId: string
  /** The chat's agent; another agent's conversation can't continue in it. */
  agent?: AiVaultAgent
  /** A room's picker: nothing takes its place; a pick opens in its own tab as its own agent. */
  alongside?: boolean
  /** Picking the chat's own conversation only closes the picker; a no-op once it has closed. */
  dismiss: () => void
  confirm: ConfirmationDialogContextValue
}

type AiVaultReplacement = AiVaultResumeHere & {
  current: () => boolean
  retry: () => Promise<void>
}

/** Whether the row's conversation can continue in the chat `/resume` was typed in. */
export function aiVaultSessionContinuesHere<Here extends Pick<AiVaultResumeHere, 'agent'>>(
  here: Here,
  session: Pick<AiVaultSession, 'agent'>
): here is Here & { agent: AiVaultAgent } {
  return here.agent !== undefined && aiVaultHistoryAgents(here.agent).includes(session.agent)
}

/** Replace this chat only after the picked chat opens; confirm busy chats first. False means the row cannot replace it. */
export function resumeAiVaultSessionHere(args: {
  session: AiVaultSession
  here: AiVaultResumeHere
  actions: Pick<
    AiVaultSessionRowChatActions,
    'canJumpToOriginalPane' | 'resumeInNewChatWorkspaceId'
  >
  jump: (session: AiVaultSession) => void
}): false | Promise<void> {
  const { session, actions } = args
  let current = (): boolean => true
  const chat = findChatTab(args.here)
  const here: AiVaultReplacement = {
    ...args.here,
    current: () => current(),
    retry: async () => {
      const anchor = findChatTab(args.here)
      if (
        anchor?.entityId === chat?.entityId &&
        anchor?.executionHostId === chat?.executionHostId
      ) {
        await resumeAiVaultSessionHere(args)
      }
    }
  }
  const structured = session.structuredSession
  // A group room never replaces this chat; it opens in its own tab.
  if (structured && isBotGroupMemberSession(structured.sessionId)) {
    here.dismiss()
    return activateAiVaultStructuredSession(session).then(() => undefined)
  }
  if (structured && structured.sessionId === findChatTab(here)?.entityId) {
    here.dismiss()
    return Promise.resolve()
  }
  // One conversation never runs in two chats, so one already open is switched to.
  if (actions.canJumpToOriginalPane) {
    args.jump(session)
    return Promise.resolve()
  }
  if (!aiVaultSessionContinuesHere(here, session)) {
    return false
  }
  let replace: (intent: ChatOpenIntent) => Promise<void>
  if (structured) {
    if (
      structured.workspaceId !== here.workspaceId ||
      chatLivesOnOtherHost(here, session.executionHostId)
    ) {
      // Another workspace's or host's chat can't take this one's place; it opens where it lives.
      return activateAiVaultStructuredSession(session).then((opened) => {
        if (opened) {
          here.dismiss()
        }
      })
    }
    replace = (intent) => {
      intent.stop()
      return revealInPlaceOf(here, structured, session.executionHostId)
    }
  } else if (
    actions.resumeInNewChatWorkspaceId &&
    adoptsCliConversations(session.agent) &&
    // Session cwd ties between same-folder workspaces resolve to either.
    worktreeIdsShareCheckout(actions.resumeInNewChatWorkspaceId, here.workspaceId)
  ) {
    const rowAgent = session.agent
    replace = (intent) => resumeInPlaceOf(here, session, rowAgent, intent)
  } else {
    return false
  }
  const agent = here.agent
  const intent = watchChatOpenIntent()
  if (!chat) {
    return replace(intent).finally(intent.stop)
  }
  const confirmReplace = (signal: AbortSignal) =>
    here.confirm({
      title: translate('components.native-chat.resumeCommand.replaceTitle', 'Replace this chat?'),
      description: translate(
        'components.native-chat.resumeCommand.replaceDescription',
        'Resuming “{{title}}” here will stop what {{agent}} is doing in this chat.',
        { title: session.title, agent: agentLabel(agent) }
      ),
      confirmLabel: translate('components.native-chat.resumeCommand.replace', 'Replace'),
      confirmVariant: 'destructive',
      initialFocus: 'confirm',
      ignoresOpeningGesture: true,
      signal
    })
  return admitStructuredAgentSession(
    here.workspaceId,
    chat,
    `replace:${session.id}`,
    (busy, attempt) => {
      current = attempt.current
      const perform = (): Promise<void> | void =>
        current() && !intent.moved() ? replace(intent) : undefined
      if (!current() || intent.moved()) {
        return
      }
      if (!busy) {
        return perform()
      }
      here.dismiss()
      return confirmReplace(attempt.signal).then((confirmed) => {
        if (confirmed) {
          return perform()
        }
        if (current() && !intent.moved()) {
          requestNativeChatComposerFocus(chat.id)
        }
      })
    }
  ).finally(intent.stop)
}

function resumeInPlaceOf(
  here: AiVaultReplacement,
  session: AiVaultSession,
  rowAgent: CliConversationRowAgent,
  intent: ChatOpenIntent
): Promise<void> {
  const focus = captureNativeChatComposerFocusIntent()
  let openedTabId: string | null = null
  let resolve = (): void => undefined
  const settled = new Promise<void>((settle) => {
    resolve = settle
  })
  void resumeAiVaultSessionInNewChat(
    session,
    rowAgent,
    here.workspaceId,
    createNonSecureContextUuid(),
    {
      afterTabId: here.tabId,
      current: () => here.current() && !intent.moved(),
      // Why: the focus request is the one call every launch path makes once the new tab exists.
      focusIntent: {
        request: (tabId) => {
          openedTabId = tabId
          focus.request(tabId)
        },
        cancel: focus.cancel
      },
      onSettled: (settlement) => {
        const moved = intent.moved()
        intent.stop()
        // A row listed before its chat took it over lacks the link; the host's refusal names that chat.
        const owner =
          settlement?.kind === 'failed'
            ? structuredLaunchConversationOwner(settlement.error)
            : undefined
        let ownerShown: Promise<unknown> | undefined
        if (
          owner &&
          !isBotGroupMemberSession(owner.sessionId) &&
          owner.sessionId === findChatTab(here)?.entityId
        ) {
          here.dismiss()
        } else if (owner && !moved) {
          // An owner open in another tab is switched to; a closed one reopens in this chat's place.
          const elsewhere =
            isBotGroupMemberSession(owner.sessionId) ||
            owner.workspaceId !== here.workspaceId ||
            chatLivesOnOtherHost(here, session.executionHostId) ||
            findChatTabWhere(owner.workspaceId, (tab) => tab.entityId === owner.sessionId)
          ownerShown = elsewhere
            ? activateAiVaultStructuredSession({
                structuredSession: owner,
                executionHostId: session.executionHostId
              })
            : revealInPlaceOf(here, owner, session.executionHostId)
        }
        if (
          settlement?.kind === 'structured' &&
          openedTabId &&
          findChatTabWhere(here.workspaceId, (tab) => tab.id === openedTabId)
        ) {
          closeReplacedChat(here)
        } else if (settlement?.kind === 'failed' && openedTabId) {
          // Remove toasted refusal tabs; unknown outcomes retain their own badge and Retry alongside the old chat.
          useAppStore.getState().closeUnifiedTab(openedTabId)
        }
        void Promise.resolve(ownerShown).then(resolve, resolve)
        return owner !== undefined
      }
    }
  )
  return settled
}

/** Reopens a closed chat in place of this one, which closes only once the reopened tab exists. */
function revealInPlaceOf(
  here: AiVaultReplacement,
  structured: NonNullable<AiVaultSession['structuredSession']>,
  executionHostId: AiVaultSession['executionHostId']
): Promise<void> {
  return openDesktopStructuredSession(
    { kind: 'history', structuredSession: structured },
    { target: ipcOrRuntimeTargetForHostId(executionHostId) ?? undefined, retry: here.retry }
  ).then((result) => {
    if (result.kind !== 'opened' || !here.current()) {
      return
    }
    // Reported reopen success may lack a tab; replace this chat only when the reopened tab exists.
    const reopened = findChatTabWhere(
      result.target.worktreeId,
      (tab) => tab.id === result.tab.id && tab.entityId === result.target.sessionId
    )
    if (reopened) {
      // Reveal appends to the group; take this chat's slot as a new chat does (a no-op across splits).
      insertUnifiedTabAfterAnchor(result.target.worktreeId, reopened.id, here.tabId)
      closeReplacedChat(here)
    }
  })
}

function findChatTabWhere(workspaceId: string, matches: (tab: Tab) => boolean): Tab | undefined {
  return useAppStore
    .getState()
    .unifiedTabsByWorktree[workspaceId]?.find(
      (tab) => tab.contentType === 'agent-session' && matches(tab)
    )
}

function findChatTab(here: AiVaultResumeHere): Tab | undefined {
  return findChatTabWhere(here.workspaceId, (tab) => tab.id === here.tabId)
}

/** Workspace ids repeat across hosts, so a matching id alone does not make two chats neighbors. */
function chatLivesOnOtherHost(
  here: AiVaultResumeHere,
  host: AiVaultSession['executionHostId']
): boolean {
  const tab = findChatTab(here)
  return (
    tab !== undefined && structuredAgentSessionOwnerForTab(useAppStore.getState(), tab) !== host
  )
}

function closeReplacedChat(here: AiVaultReplacement): void {
  const tab = findChatTab(here)
  if (tab && here.current()) {
    // Direct close: the pin prompt belongs to the close commands, and this replacement was chosen.
    useAppStore.getState().closeUnifiedTab(tab.id)
  }
}
