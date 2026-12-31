import { useCallback, useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { botHostTarget } from '@/lib/bot-hosts'
import {
  createBotResultPlacesHook,
  type AskResultPlaces
} from '#shared/automations/use-bot-result-places'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const usePlaces = createBotResultPlacesHook({ useEffect, useState })

/** Where a bot's results can go, by the computer the bot is on. */
export function useBotResultPlaces({
  hostId,
  ...asked
}: Omit<Parameters<typeof usePlaces>[0], 'ask'> & { hostId: ExecutionHostId }) {
  const ask = useCallback<AskResultPlaces>(
    (params) => callRuntimeRpc(botHostTarget(hostId), 'bots.resultPlaces', params),
    [hostId]
  )
  return usePlaces({ ...asked, ask })
}
