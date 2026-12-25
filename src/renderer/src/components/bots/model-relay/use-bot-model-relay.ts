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
  const scopeKey = `${bot.hostId}:${bot.id}`
  const [snapshot, setSnapshot] = useState<{
    key: string
    view: BotModelRelayView | null
    error: unknown
    loaded: boolean
  }>({ key: scopeKey, view: null, error: null, loaded: false })
  const [saving, setSaving] = useState(false)
  const requestSeq = useRef(0)
  const botRef = useRef(bot)

  useEffect(() => {
    botRef.current = bot
  }, [bot])

  const refresh = useCallback(async () => {
    const key = `${botRef.current.hostId}:${botRef.current.id}`
    if (!supported) {
      setSnapshot((prev) =>
        prev.key === key
          ? { ...prev, loaded: true }
          : { key, view: null, error: null, loaded: true }
      )
      return
    }
    const seq = ++requestSeq.current
    await readRelaySafely(
      botRef.current,
      (result) => {
        if (seq === requestSeq.current) {
          setSnapshot({ key, view: result, error: null, loaded: true })
        }
      },
      (cause) => {
        if (seq === requestSeq.current) {
          setSnapshot((prev) => ({
            key,
            view: prev.key === key ? prev.view : null,
            error: cause,
            loaded: true
          }))
        }
      },
      () => {
        if (seq === requestSeq.current) {
          setSnapshot((prev) =>
            prev.key === key
              ? { ...prev, loaded: true }
              : { key, view: null, error: null, loaded: true }
          )
        }
      }
    )
  }, [supported])

  useEffect(() => {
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
    const key = `${botRef.current.hostId}:${result.botId}`
    setSnapshot({
      key,
      view: { botId: result.botId, config: result.config, state: result.state },
      error: null,
      loaded: true
    })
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

  const sameScope = snapshot.key === scopeKey
  return {
    supported,
    view: sameScope ? snapshot.view : null,
    loading: !sameScope || !snapshot.loaded,
    error: sameScope ? snapshot.error : null,
    saving,
    refresh,
    setRelay,
    switchSlot,
    setPrimary
  }
}
