import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { useEffect, useState } from 'react'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botTarget, useStableBotRef, type BotRef } from '@/lib/bot-hosts'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { BOTS_FEISHU_LOCAL_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import type { FeishuLocalState } from '../../../../../shared/bots/feishu-local'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

const OFF_BOT: BotRef = { hostId: LOCAL_EXECUTION_HOST_ID, id: '' }

export function feishuCall<T>(
  bot: BotRef,
  method: string,
  params: unknown = { botId: bot.id }
): Promise<T> {
  return callRuntimeRpc<T>(botTarget(bot), `bots.feishuLocal.${method}`, params)
}
export function feishuSourceOwner(bot: BotRef): HttpLinkSourceOwner {
  const target = botTarget(bot)
  return target.kind === 'environment'
    ? { kind: 'runtime', runtimeEnvironmentId: target.environmentId }
    : target
}
export function useFeishuState(bot: Bot | null) {
  const [read, setRead] = useState<{ key: string; state: FeishuLocalState | null } | null>(null)
  const stable = useStableBotRef(bot ?? OFF_BOT)
  const ref = bot ? stable : null
  const key = ref ? `${ref.hostId}\u0000${ref.id}` : ''
  const capability = useBotHostHas(
    ref ? ref.hostId : LOCAL_EXECUTION_HOST_ID,
    BOTS_FEISHU_LOCAL_CAPABILITY
  )
  useEffect(() => {
    if (!ref || !capability) {
      return
    }
    let active = true
    let generation = 0
    const refresh = (): void => {
      generation += 1
      const id = generation
      void feishuCall<FeishuLocalState>(ref, 'state')
        .catch(() => null)
        .then((state) => {
          if (active && id === generation) {
            setRead({ key, state })
          }
        })
    }
    refresh()
    const release = onBotsChanged(refresh, ref.hostId, {
      botId: ref.id,
      kinds: ['settings', 'bot']
    })
    return () => {
      active = false
      release()
    }
  }, [ref, key, capability])
  return read?.key === key ? read.state : undefined
}
