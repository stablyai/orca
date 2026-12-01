// The bots other apps keep on a computer bots run on, for Import from another app and the first-bot nudge.
import { useEffect, useState } from 'react'
import { botHostTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { BotImportSource } from '../../../../shared/bots/bot-import'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export type BotImportSourcesRead =
  | { status: 'loading' }
  | { status: 'ready'; sources: BotImportSource[] }
  | { status: 'failed' }

const LOADING: BotImportSourcesRead = { status: 'loading' }

export async function readBotImportSources(hostId: ExecutionHostId): Promise<BotImportSource[]> {
  const { sources } = await callRuntimeRpc<{ sources: BotImportSource[] }>(
    botHostTarget(hostId),
    'bots.import.sources',
    {}
  )
  return sources
}

/** Read once each time `enabled` turns on or the host changes, so a dialog opened again sees bots added since. */
export function useBotImportSources(
  enabled: boolean,
  hostId: ExecutionHostId
): BotImportSourcesRead {
  const [snapshot, setSnapshot] = useState<{
    enabled: boolean
    hostId: ExecutionHostId
    read: BotImportSourcesRead
  }>({ enabled, hostId, read: LOADING })
  const current = snapshot.enabled === enabled && snapshot.hostId === hostId
  if (!current) {
    setSnapshot({ enabled, hostId, read: LOADING })
  }
  useEffect(() => {
    if (!enabled) {
      return
    }
    let live = true
    readBotImportSources(hostId).then(
      (sources) => live && setSnapshot({ enabled, hostId, read: { status: 'ready', sources } }),
      () => live && setSnapshot({ enabled, hostId, read: { status: 'failed' } })
    )
    return () => {
      live = false
    }
  }, [enabled, hostId])
  return current ? snapshot.read : LOADING
}
