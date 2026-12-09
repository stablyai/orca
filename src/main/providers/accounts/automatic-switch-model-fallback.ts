import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  activeChatModelFallback,
  modelUsageWindow,
  sharedModelFallback,
  type ChatModelFallback,
  type SharedModelFallback
} from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import type {
  AutomaticAccountSwitchChatCut,
  AutomaticAccountSwitchCut
} from './automatic-switch-adapter'

export type ModelFallbackDeps = {
  /** The model a chat may continue on when no account has room for its own; none: it waits. */
  of: (record: AgentSessionRecord) => string | undefined
  /** Saves a chat's move to its fallback model or, with `end`, takes it back. False: not saved. */
  mark: (
    cut: Pick<AutomaticAccountSwitchChatCut, 'id' | 'record'>,
    fallback: ChatModelFallback,
    end?: true
  ) => Promise<boolean>
  /** Whether the chat still holds this fallback of an earlier move; one being taken back is not held. */
  holds: (cut: Pick<AutomaticAccountSwitchChatCut, 'id'>, fallback: ChatModelFallback) => boolean
}

/** What one switch may do when no account has room for its chats' model. `offered`: they share a
 *  fallback. `commit` saves it before a fallback candidate is selected. */
export function planModelFallback(
  provider: string,
  affected: readonly AutomaticAccountSwitchCut[],
  deps: ModelFallbackDeps | undefined,
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean,
  now: number
) {
  const chats = affected.filter((cut): cut is AutomaticAccountSwitchChatCut => Boolean(cut.record))
  // A terminal picks its own model, so one on a metered model keeps every chat waiting with it.
  const shared =
    deps && !affected.some((cut) => !cut.record && modelUsageWindow(provider, cut.subject?.model))
      ? sharedModelFallback(provider, chats, deps.of)
      : undefined
  return {
    offered: shared !== undefined,
    commit: async <T extends object>(
      candidate: { modelFallback?: true },
      select: () => Promise<T | undefined>
    ): Promise<T | undefined> => {
      if (!candidate.modelFallback) {
        return select()
      }
      return shared && deps
        ? commitWithModelFallback(shared, deps, isCurrent, now, select)
        : undefined
    }
  }
}

/** Runs `select` with every chat's fallback already saved, so no send after the move starts on the
 *  model the account lacks. Undefined, with the saved ones taken back, when a chat changed, one
 *  could not be saved or `select` moved nothing. A chat still on the fallback of an earlier move
 *  keeps that one: nothing is saved for it, so nothing of it can be taken back. Its cut may be
 *  older than a take-back, so the held fallback is read again here. */
async function commitWithModelFallback<T extends object>(
  shared: SharedModelFallback<AutomaticAccountSwitchChatCut>,
  { mark, holds }: Pick<ModelFallbackDeps, 'mark' | 'holds'>,
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean,
  now: number,
  select: () => Promise<T | undefined>
): Promise<T | undefined> {
  const saved: { chat: AutomaticAccountSwitchChatCut; fallback: ChatModelFallback }[] = []
  let moved = false
  try {
    for (const chat of shared.chats) {
      const from = chat.record.options?.model
      if (!from || !isCurrent(chat)) {
        return undefined
      }
      const held = activeChatModelFallback(chat.record)
      if (held) {
        if (!holds(chat, held)) {
          return undefined
        }
        continue
      }
      const fallback = { from, to: shared.to, turnItemId: chat.cut.turnItemId, at: now }
      if (!(await mark(chat, fallback))) {
        return undefined
      }
      saved.push({ chat, fallback })
    }
    const result = await select()
    moved = result !== undefined
    return result && { ...result, modelFallback: { ...shared, chats: saved.map((s) => s.chat) } }
  } finally {
    if (!moved) {
      await Promise.all(saved.map(({ chat, fallback }) => mark(chat, fallback, true)))
    }
  }
}
