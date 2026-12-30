import {
  isSameTerminalText,
  type TerminalInputRead
} from '#shared/agent-session/view/unsent-terminal-input'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import { appendNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import type { NativeChatLaunchDraft } from '@/lib/agent-session/launch/prompt/native-chat-launch-prompt'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRemoteRuntimePtyOwner } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { useAppStore } from '@/store/index'

/** The agent's input line as its host reads it, and how often anyone typed there; null when the
 *  host can't say. The pane's own screen reads fewer agents and does not count. */
export async function readTerminalInputOnHost(
  ptyId: string,
  paneKey: string
): Promise<TerminalInputRead | null> {
  try {
    const remote = getRemoteRuntimePtyOwner(ptyId)
    const target = remote?.target ?? { kind: 'local' as const }
    const terminal =
      remote?.terminal ??
      (
        await callRuntimeRpc(target, 'terminal.resolvePane', {
          paneKey: toHostSessionPaneKey(paneKey)
        })
      ).terminal.handle
    const params = { terminal, screen: true as const, limit: 1, composer: true as const }
    return (await callRuntimeRpc(target, 'terminal.read', params, { timeoutMs: 5000 })).terminal
  } catch {
    return null
  }
}

export type HeldTerminalDraft =
  | Pick<NativeChatLaunchDraft, 'text' | 'fromTerminal'>
  | null
  | undefined

/** Saves words only the terminal's line holds in the pane's composer, before a send clears that
 *  line. Returns them, or null when they could not be saved. */
export function saveTerminalLine(
  paneKey: string,
  words: string,
  /** What the composer already took from that line. */
  heldDraft: HeldTerminalDraft
): string | null {
  const status = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
  const isKept =
    // Words picked up from the line read the same again unless a person changed them.
    (heldDraft?.fromTerminal
      ? words === heldDraft.text
      : heldDraft && isSameTerminalText(words, heldDraft.text)) ||
    // An agent puts a message it was stopped on back on its line.
    (status?.interrupted === true && isSameTerminalText(words, status.prompt))
  const unshown = isKept ? '' : words
  return appendNativeChatDraftCache(paneKey, unshown) ? unshown : null
}
