import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { moveStructuredAgentLaunchDraft } from '@/lib/agent-session/launch/structured-agent-session-launch-draft'
import {
  appendNativeChatDraftCache,
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import { agentLabel } from '#shared/ai-vault/session-display/ai-vault-session-filters'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  readyTerminalForChat,
  TERMINAL_MOVE_READ_ROWS,
  type TerminalChatMove
} from '#shared/agent-session/view/terminal-chat-move'
import { terminalOnlyWords } from '#shared/agent-session/view/unsent-terminal-input'
import {
  discardUnsentTitle,
  unsentWillBeDiscarded
} from '@/lib/agent-session/resume/unsent-terminal-loss-text'
import { createTerminalAgentKeys } from '../../terminal/tab-lifecycle/stop-terminal-agent-reply'
import type { CliChatResumeSource } from './cli-chat-resume-source'

/** Whether the terminal may close: null when the person said no, never for a chat that could not
 *  open. Throws when the terminal's state is not known or its words could not be saved, so nothing
 *  closes on a guess. */
export async function readyCliChatResumeTerminal(
  source: CliChatResumeSource,
  target: RuntimeClientTarget,
  confirm: ConfirmationDialogContextValue,
  /** Opens the chat that takes the words; undefined when it could not open. */
  openChat: () => Promise<string | undefined>,
  signal: AbortSignal
): Promise<(() => boolean) | null> {
  const { terminal } = await callRuntimeRpc(
    target,
    'terminal.resolvePane',
    { paneKey: toHostSessionPaneKey(source.paneKey), worktreeId: source.workspaceId },
    { signal }
  )
  const keys = createTerminalAgentKeys(source.paneKey, target, signal)
  let chatOpened = true
  const openChatOnce = async (): Promise<string | undefined> => {
    const sessionId = await openChat()
    chatOpened = sessionId !== undefined
    return sessionId
  }
  try {
    const result = await readyTerminalForChat({
      agent: source.agent,
      conversationId: source.providerSessionId,
      // From the pane's host: the pane need not be mounted here.
      read: async () =>
        (
          await callRuntimeRpc(
            target,
            'terminal.read',
            { terminal: terminal.handle, screen: true, limit: TERMINAL_MOVE_READ_ROWS },
            { signal }
          )
        ).terminal,
      status: () => useAppStore.getState().agentStatusByPaneKey.get(source.paneKey),
      press: (key) => keys.press(terminal.handle, key),
      ask: askAboutLoss(source, confirm, signal),
      keep: keepWordsInChat(source, openChatOnce),
      isCancelled: () => signal.aborted
    })
    if (result.kind === 'ready') {
      return result.mayClose
    }
    if (result.kind === 'declined') {
      return null
    }
    if (!chatOpened) {
      return () => false
    }
    throw new Error(`The terminal was left open: ${result.kind}.`)
  } finally {
    keys.dispose()
  }
}

function askAboutLoss(
  source: CliChatResumeSource,
  confirm: ConfirmationDialogContextValue,
  signal: AbortSignal
): TerminalChatMove['ask'] {
  return ({ stops, loss }) =>
    confirm({
      title:
        stops || !loss
          ? translate(
              'components.native-chat.resumeInNewChat.stopTitle',
              'Stop {{agent}} in this terminal?',
              { agent: agentLabel(source.agent) }
            )
          : discardUnsentTitle(loss),
      ...(stops && loss ? { description: unsentWillBeDiscarded(loss) } : {}),
      confirmLabel: stops
        ? translate('components.native-chat.resumeInNewChat.stopAndSwitch', 'Stop and switch')
        : translate(
            'components.native-chat.resumeInNewChat.discardAndSwitch',
            'Discard and switch'
          ),
      confirmVariant: 'destructive',
      cancelLabel: translate('common.cancel', 'Cancel'),
      initialFocus: 'cancel',
      aboveMenus: true,
      signal
    })
}

/** Saves the terminal's words in the new chat's composer, without those its chat view already took. */
function keepWordsInChat(
  source: CliChatResumeSource,
  openChat: () => Promise<string | undefined>
): TerminalChatMove['keep'] {
  let kept = ''
  return async (words) => {
    const sessionId = await openChat()
    if (!sessionId) {
      return false
    }
    const taken = useAppStore.getState().nativeChatLaunchDraftByTabId[source.tabId]
    const next = terminalOnlyWords(
      words,
      taken?.fromTerminal && taken.adopted ? taken.text : undefined
    )
    if (next === kept) {
      return true
    }
    const scope = structuredAgentSessionDraftScopeKey(sessionId)
    const untouched = readNativeChatDraftCache(scope) === kept
    if (untouched) {
      writeNativeChatDraftCache(scope, '')
    }
    const saved = appendNativeChatDraftCache(
      scope,
      untouched ? next : terminalOnlyWords(next, kept),
      {
        workspaceId: source.workspaceId,
        executionHostId: source.executionHostId
      }
    )
    kept = next
    return saved
  }
}

/** The chat view's own draft follows its pane, which is about to close. */
export function moveCliChatResumeDraft(source: CliChatResumeSource, sessionId: string): void {
  moveStructuredAgentLaunchDraft(
    { sessionId, worktreeId: source.workspaceId, executionHostId: source.executionHostId },
    source.paneKey
  )
}
