import type {
  ChatModelFallback,
  SharedModelFallback
} from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import type {
  AutomaticAccountSwitchCut,
  HostAutomaticAccountSwitchRequest
} from './automatic-switch-adapter'

/** Runs `commit` with every chat's fallback already saved. Undefined, with the saved ones taken
 *  back, when a chat changed, one could not be saved or `commit` moved nothing. */
export async function commitWithModelFallback<T>(
  shared: SharedModelFallback<AutomaticAccountSwitchCut> | undefined,
  mark: HostAutomaticAccountSwitchRequest['markModelFallback'],
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean,
  now: number,
  commit: () => Promise<T | undefined>
): Promise<T | undefined> {
  if (!shared) {
    return commit()
  }
  if (!mark) {
    return undefined
  }
  const saved: { chat: AutomaticAccountSwitchCut; fallback: ChatModelFallback }[] = []
  let moved = false
  try {
    for (const chat of shared.chats) {
      const from = chat.record.options?.model
      if (!from || !isCurrent(chat)) {
        return undefined
      }
      const fallback = { from, to: shared.to, turnItemId: chat.cut.turnItemId, at: now }
      if (!(await mark(chat, fallback))) {
        return undefined
      }
      saved.push({ chat, fallback })
    }
    const result = await commit()
    moved = result !== undefined
    return result
  } finally {
    if (!moved) {
      await Promise.all(saved.map(({ chat, fallback }) => mark(chat, fallback, true)))
    }
  }
}
