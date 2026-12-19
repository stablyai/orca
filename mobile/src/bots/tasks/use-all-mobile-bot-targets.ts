import { useEffect, useMemo, useState } from 'react'
import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { homeBotsQuery, type HomeComputerBots } from '../../home/bots/home-bots-query'
import { selectConnectableHostProfiles } from '../../host-catalog/host-catalog-selection'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../../host-screen/catalog/host-list-queries'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { hostObserverOptions } from '../../query/host-query'
import { useAllHostClients } from '../../transport/connection/use-all-host-clients'
import {
  aggregateMobileBotTargets,
  pickDefaultTaskBotTarget,
  type AggregatedMobileBotTargets,
  type HostBotsSnapshotInput
} from './all-mobile-bot-targets'

export { pickDefaultTaskBotTarget }

export const LAST_TASK_BOT_KEY_STORAGE = 'orca:botTasks:lastBotKey'

export async function readLastTaskBotKey(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(LAST_TASK_BOT_KEY_STORAGE)
  } catch {
    return null
  }
}

export async function saveLastTaskBotKey(key: string): Promise<void> {
  try {
    await AsyncStorage.setItem(LAST_TASK_BOT_KEY_STORAGE, key)
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

const combine = (results: QueryObserverResult<HomeComputerBots>[]) => ({
  data: results.map((result) => result.data),
  loading: results.some((result) => result.isPending && result.fetchStatus !== 'idle')
})

export type UseAllMobileBotTargetsResult = AggregatedMobileBotTargets & {
  hosts: HostProfile[]
  connectedHosts: HostProfile[]
  loading: boolean
  onlineCount: number
}

/**
 * Shared multi-machine bot catalog for Mobile Bot Tasks and side-rail drawers.
 * Reads `homeBotsQuery` across every paired host + its one-hop relayed servers and deduplicates.
 */
export function useAllMobileBotTargets(options?: {
  enabled?: boolean
}): UseAllMobileBotTargetsResult {
  const enabled = options?.enabled ?? true
  const t = useMobileTranslation()
  const fallbackHostName = t('bots.items.thisComputer', 'The computer')
  const [hosts, setHosts] = useState<HostProfile[]>([])

  useEffect(() => {
    if (!enabled) {
      return
    }
    let live = true
    void loadHostCatalog()
      .then((catalog: HostCatalogEntry[]) => {
        if (live) {
          setHosts(selectConnectableHostProfiles(catalog))
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [enabled])

  const hostIds = useMemo(() => (enabled ? hosts.map((host) => host.id) : []), [enabled, hosts])
  const allClients = useAllHostClients(hostIds, { autoConnectHostIds: hostIds })

  const clientByHostId = useMemo(
    () => new Map(allClients.map((entry) => [entry.hostId, entry])),
    [allClients]
  )

  const connectedHosts = useMemo(
    () =>
      hosts.filter((host) => {
        const entry = clientByHostId.get(host.id)
        return entry?.state === 'connected' && entry.client !== null
      }),
    [hosts, clientByHostId]
  )

  const queries = useMemo(
    () =>
      hosts.map((host) => {
        const entry = clientByHostId.get(host.id)
        const client = entry?.state === 'connected' ? entry.client : null
        return {
          ...hostObserverOptions(
            homeBotsQuery,
            client,
            host.id,
            HOST_LIST_TARGET,
            NO_HOST_LIST_INPUT
          ),
          enabled: enabled && client !== null
        }
      }),
    [hosts, clientByHostId, enabled]
  )

  const { data: results, loading } = useQueries({ queries, combine, subscribed: enabled })

  const aggregated = useMemo(() => {
    const inputs: HostBotsSnapshotInput[] = []
    hosts.forEach((host, index) => {
      const entry = clientByHostId.get(host.id)
      const read = results[index]
      if (!read) {
        return
      }
      inputs.push({
        pairedHostId: host.id,
        hostName: host.name || fallbackHostName,
        client: entry?.client ?? null,
        online: entry?.state === 'connected' && entry.client !== null,
        answers: read.answers
      })
    })
    return aggregateMobileBotTargets(inputs, fallbackHostName)
  }, [hosts, clientByHostId, results, fallbackHostName])

  return {
    ...aggregated,
    hosts,
    connectedHosts,
    loading: loading && aggregated.targets.length === 0,
    onlineCount: connectedHosts.length
  }
}
