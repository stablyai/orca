import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createAgentInterruptInference } from '@/components/terminal-pane/agent-status/input-inference/agent-interrupt-inference'
import { moveStructuredAgentLaunchDraft } from '@/lib/agent-session/launch/structured-agent-session-launch-draft'
import { moveNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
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
import {
  isSameTerminalText,
  readUnsentTerminalInput
} from '#shared/agent-session/view/unsent-terminal-input'
import { appendReturnedDraftText } from '#shared/native-chat/input/drafts/returned-draft-text'
import {
  discardUnsentTitle,
  unsentWillBeDiscarded
} from '@/lib/agent-session/resume/unsent-terminal-loss-text'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

type CliChatResumeUnsentSource = {
  workspaceId: string
  paneKey: string
  agent: string
  providerSessionId: string
  executionHostId: ExecutionHostId
}

export async function readyCliChatResumeTerminal(
  source: CliChatResumeUnsentSource,
  target: RuntimeClientTarget,
  confirm: ConfirmationDialogContextValue,
  words: CliChatResumeWords,
  signal: AbortSignal
): Promise<Extract<TerminalChatMoveResult, { kind: 'ready' }> | null> {
  const pane = { paneKey: toHostSessionPaneKey(source.paneKey), worktreeId: source.workspaceId }
  const resolved = await callRuntimeRpc(target, 'terminal.resolvePane', pane, { signal })
  words.setIncarnation(resolved.terminal.incarnationId)
  const terminal = resolved.terminal.handle
  const status = () => useAppStore.getState().agentStatusByPaneKey.get(source.paneKey)
  const inference = createAgentInterruptInference({
    paneKey: source.paneKey,
    getStatusEntry: status,
    inferInterrupt: (request) => window.api.agentStatus.inferInterrupt(request).catch(() => false)
  })
  const result = await readyTerminalForChat({
    agent: source.agent,
    conversationId: source.providerSessionId,
    read: async (closing) => {
      const params = {
        terminal,
        screen: true as const,
        limit: TERMINAL_MOVE_READ_ROWS,
        composer: true as const,
        ...(closing ? { closing } : {})
      }
      return (await callRuntimeRpc(target, 'terminal.read', params, { signal })).terminal
    },
    status,
    press: async (key) => {
      const before = status() ?? null
      const args = { terminal, text: key }
      await callRuntimeRpc(target, 'terminal.send', args, { signal })
      if (key === '\x1b') {
        void inference.observeInputIntent('plain-escape', before)
      }
    },
    ask: ({ stops, loss }) => {
      const stopTitle = translate(
        'components.native-chat.resumeInNewChat.stopTitle',
        'Stop {{agent}} in this terminal?',
        { agent: agentLabel(source.agent) }
      )
      const stopLabel = translate(
        'components.native-chat.resumeInNewChat.stopAndSwitch',
        'Stop and switch'
      )
      const discardLabel = translate(
        'components.native-chat.resumeInNewChat.discardAndSwitch',
        'Discard and switch'
      )
      return confirm({
        title: stops || !loss ? stopTitle : discardUnsentTitle(loss),
        ...(stops && loss ? { description: unsentWillBeDiscarded(loss) } : {}),
        confirmLabel: stops ? stopLabel : discardLabel,
        confirmVariant: 'destructive',
        cancelLabel: translate('common.cancel', 'Cancel'),
        initialFocus: 'cancel',
        aboveMenus: true,
        signal
      })
    },
    keep: words.keep,
    isCancelled: () => signal.aborted
  }).finally(() => inference.dispose())
  if (result.kind === 'ready') {
    return result
  }
  words.stay(result.words)
  if (result.kind === 'declined') {
    return null
  }
  throw new Error(`The terminal was left open: ${result.kind}.`)
}

type CliChatResumeWords = {
  keep: TerminalChatMove['keep']
  stay: (onLine?: string | null) => void
  stayOnHost: (target: RuntimeClientTarget) => Promise<void>
  setIncarnation: (id: string | null | undefined) => void
}

/** Reads the unsent line only when the exact source terminal incarnation is still live on the host. */
async function readCliChatResumeUnsentLine(
  source: CliChatResumeUnsentSource,
  target: RuntimeClientTarget,
  expectedIncarnationId?: string
): Promise<string | null> {
  try {
    const pane = { paneKey: toHostSessionPaneKey(source.paneKey), worktreeId: source.workspaceId }
    const { terminal } = await callRuntimeRpc(target, 'terminal.resolvePane', pane, {
      timeoutMs: 5_000
    })
    if (
      !terminal.ptyId ||
      terminal.connected === false ||
      (expectedIncarnationId && terminal.incarnationId !== expectedIncarnationId)
    ) {
      return null
    }
    const read = await callRuntimeRpc(
      target,
      'terminal.read',
      { terminal: terminal.handle, screen: true, limit: TERMINAL_MOVE_READ_ROWS, composer: true },
      { timeoutMs: 5_000 }
    )
    return readUnsentTerminalInput(read.terminal)?.words ?? null
  } catch {
    return null
  }
}

export function cliChatResumeWords(source: CliChatResumeUnsentSource): CliChatResumeWords {
  const scope = source.paneKey
  const before = readNativeChatDraftCache(scope)
  let [kept, written] = ['', before]
  let incarnation: string | undefined
  const owner = { workspaceId: source.workspaceId, executionHostId: source.executionHostId }
  const write = (text: string): void => {
    written = text
    const doc = text === readNativeChatDraftCache(scope) ? {} : { document: undefined }
    updateNativeChatComposerDraft(scope, { text, ...doc, unsavedText: '', owner }, 'immediate')
  }
  const stay = (onLine?: string | null): void => {
    if (kept && onLine && onLine.includes(kept) && readNativeChatDraftCache(scope) === written) {
      write(before)
    }
    kept = ''
  }
  return {
    keep: async (words) => {
      const draft = readNativeChatDraftCache(scope)
      if (words && words !== kept) {
        const grown = kept !== '' && draft === written && words.includes(kept)
        const base = grown ? before : draft
        write(isSameTerminalText(draft, words) ? draft : appendReturnedDraftText(base, words))
        kept = words
      }
      return nativeChatComposerDraftWriteSettled(scope)
    },
    stay,
    stayOnHost: async (target) => {
      if (kept) {
        stay(await readCliChatResumeUnsentLine(source, target, incarnation))
      }
    },
    setIncarnation: (id) => {
      if (id) {
        incarnation = id
      }
    }
  }
}

export function moveCliChatResumeDraft(
  source: CliChatResumeUnsentSource,
  sessionId: string | undefined
): void {
  if (!sessionId) {
    return
  }
  moveStructuredAgentLaunchDraft(
    { sessionId, worktreeId: source.workspaceId, executionHostId: source.executionHostId },
    source.paneKey
  )
}

/** Undoes the move when the terminal stays after all. */
export function returnCliChatResumeDraft(
  source: CliChatResumeUnsentSource,
  sessionId: string | undefined
): void {
  if (!sessionId) {
    return
  }
  moveNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(sessionId), source.paneKey, {
    workspaceId: source.workspaceId,
    executionHostId: source.executionHostId
  })
}
