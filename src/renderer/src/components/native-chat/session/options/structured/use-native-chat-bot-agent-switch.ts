import { useCallback, useRef, useState } from 'react'
import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { setNativeChatComposerTargetSelection } from '@/store/native-chat/drafts/native-chat-composer-draft-store'

type ApplyingSwitch = { scopeKey: string; agent: string }

/** What an immediate bot-chat switch did: applied, or refused by the host. */
export type BotAgentSwitchOutcome = 'applied' | 'failed'

/**
 * Switches an idle bot chat's agent at once through `bots.chat.setAgent`.
 * Returns 'skipped' synchronously when it does not apply, so a staged pick shows in the same render;
 * the caller stages the pick instead on 'skipped' or 'failed'.
 */
export function useNativeChatBotAgentSwitch(args: {
  bot?: BotRef | null
  sessionId: string
  scopeKey: string
  turnRunning?: boolean
}): {
  applyingAgent: string | null
  isApplying: () => boolean
  applyNow: (
    agent: string,
    activeAgent: string,
    options?: Readonly<Record<string, string>>
  ) => Promise<BotAgentSwitchOutcome> | 'skipped'
} {
  const { bot, sessionId, scopeKey, turnRunning } = args
  // The agent an applying `bots.chat.setAgent` moves the chat to. Until it settles, another pick
  // would race it: the picker skips a pick of the still-displayed agent, so the late RPC wins.
  // Kept per chat, so a switch still applying in one chat never shows in the next one.
  const [applying, setApplying] = useState<ApplyingSwitch | null>(null)
  const applyingRef = useRef<ApplyingSwitch | null>(null)
  const scopeRef = useRef(scopeKey)
  scopeRef.current = scopeKey
  const isApplying = useCallback(() => applyingRef.current?.scopeKey === scopeRef.current, [])
  const applyNow = useCallback(
    (
      agent: string,
      activeAgent: string,
      options?: Readonly<Record<string, string>>
    ): Promise<BotAgentSwitchOutcome> | 'skipped' => {
      if (!bot || turnRunning || agent === activeAgent) {
        return 'skipped'
      }
      const entry: ApplyingSwitch = { scopeKey, agent }
      applyingRef.current = entry
      setApplying(entry)
      return setBotChatAgent(bot, sessionId, agent, options)
        .then(
          (): BotAgentSwitchOutcome => {
            setNativeChatComposerTargetSelection(scopeKey, undefined)
            return 'applied'
          },
          // A turn started meanwhile or the host is older: the caller stages the pick instead.
          (): BotAgentSwitchOutcome => 'failed'
        )
        .finally(() => {
          // A later switch owns the state now; this one only clears its own.
          if (applyingRef.current === entry) {
            applyingRef.current = null
            setApplying(null)
          }
        })
    },
    [bot, scopeKey, sessionId, turnRunning]
  )
  const applyingAgent = applying?.scopeKey === scopeKey ? applying.agent : null
  return { applyingAgent, isApplying, applyNow }
}

async function setBotChatAgent(
  bot: BotRef,
  chatId: string,
  agent: string,
  options?: Readonly<Record<string, string>>
): Promise<void> {
  await callBotRpc(bot, 'bots.chat.setAgent', {
    botId: bot.id,
    chatId,
    agent,
    ...(options?.model ? { model: options.model } : {}),
    ...(options?.effort ? { effort: options.effort } : {}),
    ...(options ? { options } : {})
  })
}
