import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useGlobalSearchParams } from 'expo-router'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { useHostBotsEntry } from '../../bots/host-bot-store'
import { hostBotsKey, readHostBots } from '../../bots/host-bots-read'
import {
  cachedHostWorktrees,
  hostWorktreeCatalogKey
} from '../../host-screen/catalog/host-list-queries'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { firstParam } from '../../navigation/route-param-reader'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import {
  readWorktreeCatalogSnapshot,
  type WorktreeCatalogSnapshot
} from '../../worktree/catalog/worktree-catalog-snapshot-client'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { buildBackSwitcherLayout, type BackSwitcherLayout } from './back-switcher-geometry'
import {
  buildBackSwitcherSections,
  type BackSwitcherBotSource,
  type BackSwitcherSection
} from './back-switcher-sections'

const EMPTY_WORKTREES: readonly Worktree[] = []
const lastRelayedBotsByHost = new Map<string, readonly BackSwitcherBotSource[]>()

export type BackSwitcherData = {
  hostId: string | undefined
  currentWorktreeId: string | undefined
  currentExecutionHost: ExecutionHostId | undefined
  sections: readonly BackSwitcherSection[]
  layout: BackSwitcherLayout
  loading: boolean
}

export function useBackSwitcherData(): BackSwitcherData {
  const t = useMobileTranslation()
  const params = useGlobalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
  }>()
  const hostId = firstParam(params.hostId) || undefined
  const currentWorktreeId = firstParam(params.worktreeId) || undefined
  const currentExecutionHost = useWorkspaceExecutionHost()
  const queryClient = useQueryClient()
  const clients = useRpcClientContext()

  const localBotsKey = hostId ? hostBotsKey(hostId) : null
  const localBotsEntry = useHostBotsEntry(localBotsKey)

  const [worktrees, setWorktrees] = useState<readonly Worktree[]>(
    () => cachedHostWorktrees(queryClient, hostId) ?? EMPTY_WORKTREES
  )
  const [relayedBots, setRelayedBots] = useState<readonly BackSwitcherBotSource[]>(() =>
    hostId ? (lastRelayedBotsByHost.get(hostId) ?? []) : []
  )
  const [loading, setLoading] = useState(
    () => (localBotsEntry?.bots.length ?? 0) === 0 && worktrees.length === 0
  )
  const [now] = useState(() => Date.now())

  useEffect(() => {
    if (!hostId) {
      setLoading(false)
      return
    }
    const client = clients.getAllClients().find((entry) => entry.hostId === hostId)?.client
    if (!client) {
      setLoading(false)
      return
    }
    let cancelled = false
    const previousSnapshot = queryClient.getQueryData<WorktreeCatalogSnapshot>(
      hostWorktreeCatalogKey(hostId)
    )

    const localBotsPromise = readHostBots(client, hostBotsKey(hostId)).catch(() => null)

    const worktreePromise = readWorktreeCatalogSnapshot(client, previousSnapshot)
      .then((snapshot) => {
        if (cancelled) {
          return
        }
        queryClient.setQueryData(hostWorktreeCatalogKey(hostId), snapshot)
        setWorktrees(snapshot.worktrees)
      })
      .catch(() => {})

    const relayHosts = (relayHostsFeed(client).getSnapshot() ?? []).filter(
      (server) => server.relay === 'ready'
    )

    const relayedBotsPromise =
      relayHosts.length > 0
        ? Promise.all(
            relayHosts.map(async (server) => {
              const scoped = scopeRpcClientToExecutionHost(client, server.hostId)
              const read = await readHostBots(scoped, hostBotsKey(hostId, server.hostId)).catch(
                () => null
              )
              if (!read || read.kind !== 'bots') {
                return [] as BackSwitcherBotSource[]
              }
              return read.bots.map((bot): BackSwitcherBotSource => ({
                bot,
                place: { pairedHostId: hostId, executionHost: server.hostId },
                hostLabel: server.label,
                needsYouCount: read.needsYou[bot.id] ?? 0
              }))
            })
          ).then((groups) => {
            if (cancelled) {
              return
            }
            const flattened = groups.flat()
            lastRelayedBotsByHost.set(hostId, flattened)
            setRelayedBots(flattened)
          })
        : Promise.resolve()

    void Promise.allSettled([localBotsPromise, worktreePromise, relayedBotsPromise]).then(() => {
      if (!cancelled) {
        setLoading(false)
      }
    })

    return () => {
      cancelled = true
    }
  }, [hostId, clients, queryClient])

  const bots = useMemo((): readonly BackSwitcherBotSource[] => {
    if (!hostId) {
      return []
    }
    const local: BackSwitcherBotSource[] = (localBotsEntry?.bots ?? []).map((bot) => ({
      bot,
      place: { pairedHostId: hostId, executionHost: LOCAL_EXECUTION_HOST_ID },
      status: localBotsEntry?.statusByBotId.get(bot.id) ?? null,
      needsYouCount: localBotsEntry?.needsYou[bot.id] ?? 0
    }))
    return relayedBots.length > 0 ? [...local, ...relayedBots] : local
  }, [hostId, localBotsEntry, relayedBots])

  const sections = useMemo(
    () =>
      hostId
        ? buildBackSwitcherSections({
            hostId,
            bots,
            worktrees,
            currentWorktreeId,
            currentExecutionHost,
            now,
            labels: {
              botsSection: t('bots.section.title', 'Bots'),
              threadsSection: t('session.backSwitcher.activeThreads', 'Active threads'),
              needsYou: t('agents.status.needsYou', 'Needs you'),
              working: t('agents.status.working', 'Working'),
              paused: t('bots.list.paused', 'Paused')
            }
          })
        : [],
    [hostId, bots, worktrees, currentWorktreeId, currentExecutionHost, now, t]
  )

  const layout = useMemo(() => buildBackSwitcherLayout(sections), [sections])

  return {
    hostId,
    currentWorktreeId,
    currentExecutionHost,
    sections,
    layout,
    loading
  }
}
