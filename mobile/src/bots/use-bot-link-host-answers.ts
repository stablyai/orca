import { useEffect, useMemo, useRef, useState } from 'react'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../host-catalog/host-catalog-selection'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HostProfile } from '../host-catalog/host-profile'
import { useRpcClientContext } from '../transport/connection/client-context'
import { useAllHostClients } from '../transport/connection/use-all-host-clients'
import type { BotLinkHostAnswer } from '../../../src/shared/bots/bot-link-resolution'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from './host-bots-read'
import { hostConnectionEpoch } from '../query/host-status-query'
import {
  readBotLinkComputerAnswers,
  botLinkComputerIndex,
  botLinkRoute,
  withoutRelayedTwins,
  type BotLinkComputerAnswer
} from './bot-link-host-reads'

// A link must settle even when a paired computer is asleep; a host silent this long is skipped.
export const BOT_LINK_HOST_WAIT_MS = 10_000

const NO_HOSTS: HostProfile[] = []
type Discovery = { client: RpcClient; epoch: string; controller: AbortController | null }

export type BotLinkHostAnswers = {
  hosts: HostProfile[]
  answers: BotLinkHostAnswer[] | null
  /** Each answering computer by its key: which paired host reaches it, and its server name. */
  computers: ReadonlyMap<string, BotLinkComputerAnswer>
  clientFor: (hostId: string) => RpcClient | null
  failed: boolean
}

/** Every paired host's bots, and each server's it relays, once each paired host has answered or the
 *  wait ran out; null until then. An answer's `hostId` is the computer's `hostBotsKey`. */
export function useBotLinkHostAnswers(botId?: string, threadFallback = false): BotLinkHostAnswers {
  const [hosts, setHosts] = useState<HostProfile[] | null>(null)
  const [answered, setAnswered] = useState<ReadonlyMap<string, BotLinkComputerAnswer[]>>(new Map())
  const [settled, setSettled] = useState<'opening' | 'live'>()
  const ready = hosts !== null && !!settled
  const discoveries = useRef(new Map<string, Discovery | null>())
  const deadlinePassed = useRef(false)
  const catalogLoaded = useRef(false)
  const catalogFailed = useRef(false)
  const hostIds = useMemo(() => (hosts ?? NO_HOSTS).map((host) => host.id), [hosts])
  const context = useRpcClientContext()
  const clients = useAllHostClients(hostIds)

  useEffect(() => {
    let live = true
    const cancelDiscoveries = () => {
      for (const discovery of discoveries.current.values()) {
        discovery?.controller?.abort()
      }
      discoveries.current.clear()
    }
    void loadHostCatalog()
      .then((catalog) => sortHostsByLastConnected(selectConnectableHostProfiles(catalog)))
      .catch(() => {
        catalogFailed.current = true
        return NO_HOSTS
      })
      .then((profiles) => {
        if (live && !deadlinePassed.current) {
          catalogLoaded.current = true
          setHosts(profiles)
        }
      })
    const timer = setTimeout(() => {
      deadlinePassed.current = true
      if (!catalogLoaded.current) {
        catalogFailed.current = true
      }
      cancelDiscoveries()
      setSettled((state) => state ?? 'opening')
      setHosts((known) => known ?? NO_HOSTS)
    }, BOT_LINK_HOST_WAIT_MS)
    return () => {
      live = false
      clearTimeout(timer)
      cancelDiscoveries()
    }
  }, [])

  useEffect(() => {
    if (ready || deadlinePassed.current) {
      if (settled === 'opening') {
        setSettled('live')
      }
      return
    }
    const unreachableHost = (hostId: string) => {
      // A connection tick can arrive before React commits this answer.
      discoveries.current.set(hostId, null)
      setAnswered((previous) => new Map(previous).set(hostId, [unreachable(hostId)]))
    }
    for (const [hostId, pending] of discoveries.current) {
      if (!pending || context.getExistingClient(hostId)) {
        continue
      }
      // A replacement can be between retries with no registered client or open promise.
      const state = context.getKnownState(hostId)
      if (state === 'disconnected' || (state === null && !context.hasPendingAcquisition(hostId))) {
        pending.controller?.abort()
        unreachableHost(hostId)
      }
    }
    for (const entry of clients) {
      const previous = discoveries.current.get(entry.hostId)
      if (previous === null) {
        continue
      }
      // A single Relay refusal can still recover on LAN. Only a confirmed rejection is terminal.
      const pending = context.getPendingPath(entry.hostId)
      if (
        entry.state !== 'connected' &&
        (pending === null || pending === 'relay') &&
        (context.isPairingRejected(entry.hostId) ||
          (entry.state === 'auth-failed' && entry.path !== 'relay'))
      ) {
        previous?.controller?.abort()
        unreachableHost(entry.hostId)
      } else if (entry.state === 'connected') {
        // A transport handoff can replace the connection while the first list is still in flight.
        const epoch = hostConnectionEpoch(entry.client)
        if (
          previous?.client === entry.client &&
          previous.epoch === epoch &&
          !previous.controller?.signal.aborted
        ) {
          continue
        }
        previous?.controller?.abort()
        // Keep the last complete listing if the refresh misses the deadline.
        const controller = new AbortController()
        discoveries.current.set(entry.hostId, { client: entry.client, epoch, controller })
        void readBotLinkComputerAnswers(entry.client, entry.hostId, {
          signal: controller.signal
        }).then((answers) => {
          if (
            controller.signal.aborted ||
            context.getExistingClient(entry.hostId) !== entry.client ||
            hostConnectionEpoch(entry.client) !== epoch
          ) {
            return
          }
          // A retained client can recover before the deadline, even before a pending path is known.
          if (
            answers.length === 1 &&
            answers[0]?.answer.kind === 'unreachable' &&
            entry.client.getState() !== 'connected'
          ) {
            controller.abort()
            return
          }
          discoveries.current.set(entry.hostId, { client: entry.client, epoch, controller: null })
          setAnswered((prior) => new Map(prior).set(entry.hostId, answers))
        })
      }
    }
    // A completed host may still be changing transports when the final answer arrives.
    if (
      hosts?.every(({ id }) => {
        const item = discoveries.current.get(id)
        return (
          answered.has(id) &&
          (item === null ||
            (item?.controller === null &&
              item.client === context.getExistingClient(id) &&
              item.client.getState() === 'connected' &&
              item.epoch === hostConnectionEpoch(item.client)))
        )
      })
    ) {
      setSettled('opening')
    }
  }, [clients, context, ready, settled, answered, hosts])

  const computers = useMemo(
    () =>
      botLinkComputerIndex(
        (hosts ?? NO_HOSTS).flatMap((host) => answered.get(host.id) ?? [unreachable(host.id)])
      ),
    [hosts, answered]
  )
  const answers = useMemo(() => {
    if (!ready) {
      return null
    }
    const states = new Map(clients.map(({ hostId, client }) => [hostId, client.getState()]))
    const all = [...computers.values()]
    const live = new Set(
      all
        .filter(
          ({ pairedHostId, answer }) =>
            states.get(pairedHostId) === 'connected' && answer.kind === 'bots'
        )
        .map(botLinkRoute)
    )
    // Keep the opening snapshot through the first decision. A last-moment drop must not pick a different copy.
    const listings = all.map((entry): BotLinkComputerAnswer => {
      const state = states.get(entry.pairedHostId)
      // Replacing a client can temporarily leave the paired host out of the registry.
      const waiting = (settled === 'opening' || threadFallback) && state !== 'auth-failed'
      const route = botLinkRoute(entry)
      if (state === 'connected' || (waiting && (!route || !live.has(route)))) {
        return entry
      }
      return { ...entry, answer: { kind: 'unreachable' } }
    })
    return withoutRelayedTwins(listings, botId).map(({ key, answer }) => ({ hostId: key, answer }))
  }, [ready, settled, computers, botId, clients, threadFallback])

  return {
    hosts: hosts ?? NO_HOSTS,
    answers,
    computers,
    clientFor: context.getExistingClient,
    failed: catalogFailed.current
  }
}

function unreachable(pairedHostId: string): BotLinkComputerAnswer {
  return {
    key: hostBotsKey(pairedHostId),
    pairedHostId,
    executionHost: LOCAL_EXECUTION_HOST_ID,
    answer: { kind: 'unreachable' }
  }
}
