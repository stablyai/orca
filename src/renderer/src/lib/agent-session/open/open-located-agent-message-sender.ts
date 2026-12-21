// Open a located sender: its chat, its pane through the sidebar's path when this window holds the
// tab, else that same pane through its host. Never whatever the card's saved address names now.

import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import {
  focusRendererTerminalHandle,
  focusRuntimeTerminalHandle
} from '@/components/terminal-pane/links/handles/terminal-handle-links'
import { showAgentPaneUnavailable } from '@/components/terminal-pane/agent-status/stale-agent-row'
import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from './activate-ai-vault-structured-session'
import type { StructuredSessionOpenFeedback } from './activate-ai-vault-structured-session'
import { agentMessageSenderUnavailableText } from '@/components/native-chat/messages/agent-senders/native-chat-agent-message-sender-target'
import type { AgentMessageSenderTarget } from '@/components/native-chat/messages/agent-senders/native-chat-agent-message-sender-target'
import { activateWorktreeAgentPane } from '@/components/sidebar/workspace-card/activity/use-worktree-agent-activation'
import { findTabByChatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { AppState } from '@/store/types'
import type { RuntimeTerminalResolvePane } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { LocatedAgentSender } from '@/runtime/native-chat/agent-senders/agent-sender-index'

/** older-host identifies the chat host; update may mean either side, and unreachable proves nothing. */
export type LookupFailure = 'older-host' | 'update' | 'unreachable'
/** The click's own resolution, read again after an asynchronous step, and a fresh click. */
type Click = { current: () => AgentMessageSenderTarget; reopen: () => Promise<void> }

/** The answers that prove the terminal is gone; anything else proves nothing about it. */
const TERMINAL_GONE_CODES = new Set([
  'terminal_exited',
  'terminal_gone',
  'terminal_handle_stale',
  'terminal_not_found'
])
/** A host names a missing terminal by code, or by message under runtime_error as its runtime throws. */
const provesTerminalGone = (error: unknown) =>
  error instanceof RuntimeRpcCallError &&
  (TERMINAL_GONE_CODES.has(error.code) || TERMINAL_GONE_CODES.has(error.message))

export function openLocatedAgentMessageSender(
  location: LocatedAgentSender,
  name: string | undefined,
  click: Click
): Promise<void> {
  if (location.sessionId) {
    return openLocatedChat(location, location.sessionId, name)
  }
  const tabId = heldTabId(useAppStore.getState(), location)
  if (tabId) {
    activateWorktreeAgentPane(location.worktreeId, tabId, location.paneKey)
    return Promise.resolve()
  }
  return openUnheldTerminal(location, name, click)
}

/** The located chat itself, through the same activation its sidebar row uses. */
async function openLocatedChat(
  location: LocatedAgentSender,
  sessionId: string,
  name: string | undefined
): Promise<void> {
  const host = structuredAgentSessionTargetForHost(location.host)
  if (!host) {
    structuredSessionOpenFeedback.unavailable(name)
    return
  }
  const session = {
    structuredSession: { workspaceId: location.worktreeId, sessionId }
  }
  await activateAiVaultStructuredSession(session, undefined, host)
}

/** The tab the sidebar activation opens for the located pane, when this window holds one. */
function heldTabId(
  state: Pick<AppState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>,
  location: LocatedAgentSender
): string | null {
  const chat = findTabByChatPaneKey(
    state.unifiedTabsByWorktree[location.worktreeId],
    location.paneKey
  )
  if (chat?.contentType === 'agent-session') {
    return chat.id
  }
  const tabId = parsePaneKey(location.paneKey)?.tabId
  if (!tabId) {
    return null
  }
  return (state.tabsByWorktree[location.worktreeId] ?? []).some((tab) => tab.id === tabId)
    ? tabId
    : null
}

/** The handle the located pane holds: its status row's, when that row is known to be this pane's
 *  on this host, else the host's answer for the pane itself. */
async function openUnheldTerminal(
  location: LocatedAgentSender,
  name: string | undefined,
  click: Click
): Promise<void> {
  const host = structuredAgentSessionTargetForHost(location.host)
  if (!host) {
    showLookupFailure('unreachable', name)
    return
  }
  const environmentId = host.kind === 'environment' ? host.environmentId : null
  const gone = () =>
    toast.info(agentMessageSenderUnavailableText({ kind: 'gone', sender: 'terminal' }, name))
  const row = useAppStore.getState().agentStatusByPaneKey.get(location.paneKey)
  let handle =
    row?.worktreeId === location.worktreeId && (row.connectionId ?? null) === environmentId
      ? row.terminalHandle
      : undefined
  if (!handle) {
    try {
      const { terminal } = await callRuntimeRpc<{ terminal: RuntimeTerminalResolvePane }>(
        host,
        'terminal.resolvePane',
        { paneKey: location.hostPaneKey, worktreeId: location.worktreeId }
      )
      handle = terminal.handle
    } catch (error) {
      if (provesTerminalGone(error)) {
        gone()
      } else {
        showLookupFailure(isRuntimeCompatBlockError(error) ? 'update' : 'unreachable', name)
      }
      return
    }
    // The card may have changed while the host answered: act on what it names now instead.
    const now = click.current()
    if (
      now.kind !== 'located' ||
      now.location.host !== location.host ||
      now.location.hostPaneKey !== location.hostPaneKey
    ) {
      return click.reopen()
    }
  }
  await focusTerminal(handle, environmentId, {
    gone,
    lookupFailure: (failure) => showLookupFailure(failure, name)
  })
}

export async function focusTerminal(
  handle: string,
  environmentId: string | null,
  feedback: { gone?: () => void; lookupFailure: (failure: LookupFailure) => void },
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) {
    return false
  }
  if (focusRendererTerminalHandle(handle, environmentId)) {
    return true
  }
  try {
    return await focusRuntimeTerminalHandle(handle, environmentId, signal)
  } catch (error) {
    if (signal?.aborted) {
      return false
    }
    if (provesTerminalGone(error)) {
      const gone = feedback.gone ?? showAgentPaneUnavailable
      gone()
    } else {
      feedback.lookupFailure(isRuntimeCompatBlockError(error) ? 'update' : 'unreachable')
    }
    return false
  }
}

export function showLookupFailure(
  failure: LookupFailure,
  name: string | undefined,
  feedback: StructuredSessionOpenFeedback = structuredSessionOpenFeedback
): void {
  if (failure === 'unreachable') {
    toast.error(
      translate('components.native-chat.writeNotice.unreachable', "Quibo couldn't reach the agent.")
    )
  } else {
    feedback.hostCannotOpen(name)
  }
}
