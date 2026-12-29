import {
  isPersonWrittenNativeChatMessage,
  nativeChatUserMessagePreview
} from '#shared/agent-session/view/messages/agent-session-conversation-outline'
import type {
  NativeChatTurnDiff,
  NativeChatTurnDiffFile
} from '#shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatTurnRows } from '@/components/native-chat/conversation/slots/use-native-chat-turn-membership'

export type HistoryTurn = {
  key: string
  prompt: string
  timestamp: number
  diff: NativeChatTurnDiff
}

export function recordedTurns(
  { messages, turnKeys }: Pick<NativeChatTurnRows, 'messages' | 'turnKeys'>,
  diffs: ReadonlyMap<string, NativeChatTurnDiff>,
  unsettled: string | undefined
): HistoryTurn[] {
  const turns = new Map<string, HistoryTurn>()
  for (const [index, message] of messages.entries()) {
    const key = turnKeys[index]
    if (!key || key === unsettled) {
      continue
    }
    const diff = diffs.get(key)
    if (!diff?.files.length) {
      continue
    }
    const turn = turns.get(key) ?? { key, prompt: '', diff, timestamp: 0 }
    if (!turn.prompt && isPersonWrittenNativeChatMessage(message) && !message.stoppedBeforeStart) {
      turn.prompt = nativeChatUserMessagePreview(message).text
    }
    turn.timestamp = message.timestamp ?? turn.timestamp
    turns.set(key, turn)
  }
  return [...turns.values()]
}

export type HistoryFile = {
  path: string
  first?: NativeChatTurnDiffFile
  second?: NativeChatTurnDiffFile
}

export function recordedFiles(
  first: HistoryTurn | undefined,
  second: HistoryTurn | undefined,
  resolve: (path: string) => string
): HistoryFile[] {
  const files = new Map<string, HistoryFile>()
  for (const file of first?.diff.files ?? []) {
    const path = resolve(file.path)
    files.set(path, { path, first: file })
  }
  for (const file of second?.diff.files ?? []) {
    const path = resolve(file.path)
    files.set(path, { path, first: files.get(path)?.first, second: file })
  }
  return [...files.values()]
}
