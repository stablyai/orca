import { useCallback, useEffect, useRef, useState } from 'react'
import type { Bot } from '#shared/bot-types'
import { BOTS_MODEL_RELAY_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type {
  BotModelRelayMutationResult,
  BotModelRelayReadResult
} from '#shared/rpc-contract/bot-model-relay-params'
import type { BotLaunch } from '#shared/bots/chats/bot-launch'
import type { BotModelRelay, RelaySlot } from '#shared/bots/bot-model-relay'
import { callBotRpc } from '@/lib/bot-hosts'
import { useBotHostHas } from '@/lib/bot-host-status'
import { refreshBotHost } from '@/lib/bot-catalog'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { updateBotReporting } from '../settings-view/bot-update-reporting'

export type BotModelRelayView = BotModelRelayReadResult

const RELAY_OBSERVED_KINDS = ['bot', 'settings'] as const

async function runSettled<T>(work: () => Promise<T>, onFinally: () => void): Promise<T> {
  try {
    return await work()
  } finally {
    onFinally()
  }
}

async function readRelaySafely(
  bot: Bot,
  onSuccess: (result: BotModelRelayReadResult) => void,
  onError: (cause: unknown) => void,
  onFinally: () => void
): Promise<void> {
  try {
    const result = await callBotRpc<BotModelRelayReadResult>(bot, 'bots.modelRelay.read', {
      botId: bot.id
    })
    onSuccess(result)
  } catch (cause) {
    onError(cause)
  } finally {
    onFinally()
  }
}

export function useBotModelRelay(bot: Bot) {
  const supported = useBotHostHas(bot.hostId, BOTS_MODEL_RELAY_RUNTIME_CAPABILITY)
  const [view, setView] = useState<BotModelRelayView | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  const requestSeq = useRef(0)
  const botRef = useRef(bot)

  useEffect(() => {
    botRef.current = bot
  }, [bot])

  const refresh = useCallback(async () => {
    if (!supported) {
      setLoading(false)
      return
    }
    const seq = ++requestSeq.current
    await readRelaySafely(
      botRef.current,
      (result) => {
        if (seq === requestSeq.current) {
          setView(result)
          setError(null)
        }
      },
      (cause) => {
        if (seq === requestSeq.current) {
          setError(cause)
        }
      },
      () => {
        if (seq === requestSeq.current) {
          setLoading(false)
        }
      }
    )
  }, [supported])

  useEffect(() => {
    setLoading(true)
    setView(null)
    void refresh()
  }, [refresh, bot.id, bot.hostId, bot.updatedAt])

  useEffect(
    () =>
      onBotsChanged(() => void refresh(), bot.hostId, {
        botId: bot.id,
        kinds: RELAY_OBSERVED_KINDS
      }),
    [refresh, bot.id, bot.hostId]
  )

  const applyResult = useCallback((result: BotModelRelayMutationResult) => {
    setView({ botId: result.botId, config: result.config, state: result.state })
    setError(null)
  }, [])

  const mutate = useCallback(
    async (run: () => Promise<BotModelRelayMutationResult>) => {
      setSaving(true)
      return runSettled(
        async () => {
          const result = await run()
          applyResult(result)
          void refreshBotHost(botRef.current.hostId).catch(() => undefined)
          return result
        },
        () => setSaving(false)
      )
    },
    [applyResult]
  )

  const setRelay = useCallback(
    (modelRelay: BotModelRelay | null) =>
      mutate(() =>
        callBotRpc<BotModelRelayMutationResult>(botRef.current, 'bots.modelRelay.set', {
          botId: botRef.current.id,
          modelRelay
        })
      ),
    [mutate]
  )

  const switchSlot = useCallback(
    (slot: RelaySlot) =>
      mutate(() =>
        callBotRpc<BotModelRelayMutationResult>(botRef.current, 'bots.modelRelay.switchSlot', {
          botId: botRef.current.id,
          slot
        })
      ),
    [mutate]
  )

  const setPrimary = useCallback(
    async (agent: Bot['agent'], launch: BotLaunch | undefined) => {
      setSaving(true)
      return runSettled(
        async () => {
          const updated = await updateBotReporting(botRef.current, {
            agent,
            launch: launch ?? null
          })
          if (updated) {
            await refresh()
            void refreshBotHost(botRef.current.hostId).catch(() => undefined)
          }
          return updated
        },
        () => setSaving(false)
      )
    },
    [refresh]
  )

  return {
    supported,
    view,
    loading,
    error,
    saving,
    refresh,
    setRelay,
    switchSlot,
    setPrimary
  }
}
