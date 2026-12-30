import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { moveStructuredAgentLaunchDraft } from '@/lib/agent-session/launch/structured-agent-session-launch-draft'
import { readNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { updateNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { nativeChatComposerDraftWriteSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import { agentLabel } from '#shared/ai-vault/session-display/ai-vault-session-filters'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  readyTerminalForChat,
  TERMINAL_MOVE_READ_ROWS,
  type TerminalChatMove,
  type TerminalChatMoveResult
} from '#shared/agent-session/view/terminal-chat-move'
import { isSameTerminalText } from '#shared/agent-session/view/unsent-terminal-input'
import { appendReturnedDraftText } from '#shared/native-chat/input/drafts/returned-draft-text'
import {
  discardUnsentTitle,
  unsentWillBeDiscarded
} from '@/lib/agent-session/resume/unsent-terminal-loss-text'
import { createTerminalAgentKeys } from '../../terminal/tab-lifecycle/stop-terminal-agent-reply'
import type { CliChatResumeSource } from './cli-chat-resume-source'

/** What a settled terminal still has to pass before it closes; null when the person said no. Throws
 *  when its state is not known or its words could not be saved, so nothing closes on a guess. */
export async function readyCliChatResumeTerminal(
  source: CliChatResumeSource,
  target: RuntimeClientTarget,
  confirm: ConfirmationDialogContextValue,
  words: CliChatResumeWords,
  signal: AbortSignal
): Promise<Extract<TerminalChatMoveResult, { kind: 'ready' }> | null> {
  const { terminal } = await callRuntimeRpc(
    target,
    'terminal.resolvePane',
    { paneKey: toHostSessionPaneKey(source.paneKey), worktreeId: source.workspaceId },
    { signal }
  )
  const keys = createTerminalAgentKeys(source.paneKey, target, signal)
  const result = await readyTerminalForChat({
    agent: source.agent,
    conversationId: source.providerSessionId,
    // From the pane's host: the pane need not be mounted here.
    read: async (closingAt) =>
      (
        await callRuntimeRpc(
          target,
          'terminal.read',
          {
            terminal: terminal.handle,
            screen: true,
            limit: TERMINAL_MOVE_READ_ROWS,
            composer: true,
            ...(closingAt === undefined ? {} : { closingAt })
          },
          { signal }
        )
      ).terminal,
    status: () => useAppStore.getState().agentStatusByPaneKey.get(source.paneKey),
    press: (key) => keys.press(terminal.handle, key),
    ask: askAboutLoss(source, confirm, signal),
    keep: words.keep,
    isCancelled: () => signal.aborted
  }).finally(keys.dispose)
  if (result.kind === 'ready') {
    return result
  }
  words.stay(result.words)
  if (result.kind === 'declined') {
    return null
  }
  throw new Error(`The terminal was left open: ${result.kind}.`)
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

export type CliChatResumeWords = {
  keep: TerminalChatMove['keep']
  /** The terminal stays: what its line still shows needs no second copy. Without `onLine`, it is
   *  the line last saved. */
  stay: (onLine?: string) => void
}

/** Saves the terminal's words in its own chat view's draft, which outlives a cancelled move and a
 *  quit, and follows the pane into the new chat when it closes. */
export function cliChatResumeWords(source: CliChatResumeSource): CliChatResumeWords {
  const scope = source.paneKey
  const before = readNativeChatDraftCache(scope)
  let kept = ''
  let written = before
  const write = (text: string): void => {
    written = text
    updateNativeChatComposerDraft(
      scope,
      {
        text,
        ...(text === readNativeChatDraftCache(scope) ? {} : { document: undefined }),
        // An untouched copy of the terminal's line is otherwise never saved.
        unsavedText: '',
        owner: { workspaceId: source.workspaceId, executionHostId: source.executionHostId }
      },
      'immediate'
    )
  }
  return {
    keep: async (words) => {
      const draft = readNativeChatDraftCache(scope)
      if (words && words !== kept) {
        // Only a line that still has the saved words takes their place.
        const grown = kept !== '' && draft === written && words.includes(kept)
        write(
          isSameTerminalText(draft, words)
            ? draft
            : appendReturnedDraftText(grown ? before : draft, words)
        )
        kept = words
      }
      return nativeChatComposerDraftWriteSettled(scope)
    },
    stay: (onLine = kept) => {
      if (kept && onLine.includes(kept) && readNativeChatDraftCache(scope) === written) {
        write(before)
      }
      kept = ''
    }
  }
}

/** The chat view's own draft follows its pane, which is about to close. */
export function moveCliChatResumeDraft(source: CliChatResumeSource, sessionId: string): void {
  moveStructuredAgentLaunchDraft(
    { sessionId, worktreeId: source.workspaceId, executionHostId: source.executionHostId },
    source.paneKey
  )
}
