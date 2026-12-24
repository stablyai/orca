import { useEffect, useMemo, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useGlobalSearchParams } from 'expo-router'
import type { BotRowStatus } from '../../../../src/shared/bots/bot-row-status'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { readBotComputerAnswers, type BotComputerAnswer } from '../../bots/bot-link-host-reads'
import { useHostBotsEntry } from '../../bots/host-bot-store'
import { hostBotsKey } from '../../bots/host-bots-read'
import { homeBotsQuery, type HomeComputerBots } from '../../home/bots/home-bots-query'
import { keptHomeComputers } from '../../home/bots/kept-home-computers'
import { loadHosts, peekHosts } from '../../host-catalog/host-store'
import {
  HOST_LIST_TARGET,
  NO_HOST_LIST_INPUT,
  cachedHostWorktrees,
  hostWorktreeCatalogKey
} from '../../host-screen/catalog/host-list-queries'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { firstParam } from '../../navigation/route-param-reader'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { hostQueryKey } from '../../query/host-query-key'
import { useRpcClientContext } from '../../transport/connection/client-context'
import {
  readWorktreeCatalogSnapshot,
  type WorktreeCatalogSnapshot
} from '../../worktree/catalog/worktree-catalog-snapshot-client'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { aggregateBackSwitcherBots, mergeBackSwitcherBots } from './back-switcher-bot-aggregation'
import {
  BACK_SWITCHER_BOTS_SNAPSHOT_KEY,
  parseBackSwitcherBotsSnapshot
} from './back-switcher-bots-snapshot'
import { buildBackSwitcherLayout, type BackSwitcherLayout } from './back-switcher-geometry'
import {
  buildBackSwitcherSections,
  type BackSwitcherBotSource,
  type BackSwitcherSection
} from './back-switcher-sections'

const EMPTY_WORKTREES: readonly Worktree[] = []
const lastBotAnswersByHost = new Map<string, readonly BotComputerAnswer[]>()
let lastSnapshotBots: readonly BackSwitcherBotSource[] = []

function readCachedAnswersForHost(
  queryClient: QueryClient,
  pairedHostId: string
): readonly BotComputerAnswer[] | null {
  const fromQuery = queryClient.getQueryData<HomeComputerBots>(
    hostQueryKey(pairedHostId, homeBotsQuery.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)
  )
  if (fromQuery && fromQuery.answers.length > 0) {
    return fromQuery.answers
  }
  const fromModule = lastBotAnswersByHost.get(pairedHostId)
  if (fromModule && fromModule.length > 0) {
    return fromModule
  }
  const fromKept = keptHomeComputers().get(pairedHostId)?.kept?.answers
  if (fromKept && fromKept.length > 0) {
    return fromKept
  }
  return null
}

function seedAnswersByHost(
  queryClient: QueryClient,
  hostIds: Iterable<string>
): Map<string, readonly BotComputerAnswer[]> {
  const seeded = new Map<string, readonly BotComputerAnswer[]>()
  for (const id of hostIds) {
    if (!id || seeded.has(id)) {
      continue
    }
    const cached = readCachedAnswersForHost(queryClient, id)
    if (cached) {
      seeded.set(id, cached)
    }
  }
  return seeded
}

function initialHostNames(): Map<string, string> {
  const names = new Map<string, string>()
  for (const host of peekHosts() ?? []) {
    names.set(host.id, host.name)
  }
  return names
}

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

  const [hostNames, setHostNames] = useState<Map<string, string>>(initialHostNames)
  const [snapshotBots, setSnapshotBots] = useState<readonly BackSwitcherBotSource[]>(
    () => lastSnapshotBots
  )
  const [worktrees, setWorktrees] = useState<readonly Worktree[]>(
    () => cachedHostWorktrees(queryClient, hostId) ?? EMPTY_WORKTREES
  )
  const [answersByHost, setAnswersByHost] = useState<Map<string, readonly BotComputerAnswer[]>>(
    () => {
      const knownIds = new Set<string>()
      if (hostId) {
        knownIds.add(hostId)
      }
      for (const entry of clients.getAllClients()) {
        knownIds.add(entry.hostId)
      }
      for (const host of peekHosts() ?? []) {
        knownIds.add(host.id)
      }
      for (const id of keptHomeComputers().keys()) {
        knownIds.add(id)
      }
      for (const id of lastBotAnswersByHost.keys()) {
        knownIds.add(id)
      }
      return seedAnswersByHost(queryClient, knownIds)
    }
  )
  const [loading, setLoading] = useState(
    () =>
      answersByHost.size === 0 &&
      snapshotBots.length === 0 &&
      (localBotsEntry?.bots.length ?? 0) === 0 &&
      worktrees.length === 0
  )
  const [now] = useState(() => Date.now())

  useEffect(() => {
    let cancelled = false

    const snapshotPromise = AsyncStorage.getItem(BACK_SWITCHER_BOTS_SNAPSHOT_KEY)
      .then((raw) => {
        if (cancelled) {
          return
        }
        const parsed = parseBackSwitcherBotsSnapshot(raw)
        if (parsed.length > 0) {
          lastSnapshotBots = parsed
          setSnapshotBots(parsed)
        }
      })
      .catch(() => {})

    const hostsPromise = loadHosts()
      .then((profiles) => {
        if (cancelled) {
          return
        }
        setHostNames(new Map(profiles.map((host) => [host.id, host.name])))
        setAnswersByHost((previous) => {
          let changed = false
          const next = new Map(previous)
          for (const host of profiles) {
            if (!next.has(host.id)) {
              const cached = readCachedAnswersForHost(queryClient, host.id)
              if (cached) {
                next.set(host.id, cached)
                changed = true
              }
            }
          }
          return changed ? next : previous
        })
      })
      .catch(() => {})

    const allClients = clients.getAllClients()
    const currentClient = hostId
      ? allClients.find((entry) => entry.hostId === hostId)?.client
      : undefined

    const worktreePromise =
      hostId && currentClient
        ? readWorktreeCatalogSnapshot(
            currentClient,
            queryClient.getQueryData<WorktreeCatalogSnapshot>(hostWorktreeCatalogKey(hostId))
          )
            .then((snapshot) => {
              if (cancelled) {
                return
              }
              queryClient.setQueryData(hostWorktreeCatalogKey(hostId), snapshot)
              setWorktrees(snapshot.worktrees)
            })
            .catch(() => {})
        : Promise.resolve()

    const botReadPromises = allClients
      .filter((entry) => entry.client.getState() === 'connected')
      .map(async (entry) => {
        const answers = await readBotComputerAnswers(entry.client, entry.hostId).catch(() => null)
        if (cancelled || !answers || answers.length === 0) {
          return
        }
        const hasAnyBots = answers.some((item) => item.answer.kind === 'bots')
        if (!hasAnyBots && lastBotAnswersByHost.has(entry.hostId)) {
          return
        }
        lastBotAnswersByHost.set(entry.hostId, answers)
        setAnswersByHost((previous) => {
          const next = new Map(previous)
          next.set(entry.hostId, answers)
          return next
        })
      })

    void Promise.allSettled([
      snapshotPromise,
      hostsPromise,
      worktreePromise,
      ...botReadPromises
    ]).then(() => {
      if (!cancelled) {
        setLoading(false)
      }
    })

    return () => {
      cancelled = true
    }
  }, [hostId, clients, queryClient])

  const bots = useMemo(() => {
    const allAnswers: BotComputerAnswer[] = []
    for (const answers of answersByHost.values()) {
      allAnswers.push(...answers)
    }
    const statusByKey = new Map<string, ReadonlyMap<string, BotRowStatus>>()
    if (localBotsKey && localBotsEntry) {
      statusByKey.set(localBotsKey, localBotsEntry.statusByBotId)
    }
    const liveBots = aggregateBackSwitcherBots({
      answers: allAnswers,
      hostNamesById: hostNames,
      currentHostId: hostId,
      statusByKey,
      fallbackLocal:
        hostId && localBotsEntry
          ? {
              hostId,
              bots: localBotsEntry.bots,
              statusByBotId: localBotsEntry.statusByBotId,
              needsYou: localBotsEntry.needsYou
            }
          : null
    })
    return mergeBackSwitcherBots(liveBots, snapshotBots, hostId)
  }, [answersByHost, hostNames, hostId, localBotsEntry, localBotsKey, snapshotBots])

  const sections = useMemo(
    () =>
      buildBackSwitcherSections({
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
      }),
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
