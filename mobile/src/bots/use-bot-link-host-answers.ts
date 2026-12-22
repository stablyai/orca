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
  withoutRelayedTwins,
  type BotLinkComputerAnswer
} from './bot-link-host-reads'

// A link must settle even when a paired computer is asleep; a host silent this long is skipped.
export const BOT_LINK_HOST_WAIT_MS = 10_000

const NO_HOSTS: HostProfile[] = []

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
export function useBotLinkHostAnswers(botId?: string): BotLinkHostAnswers {
  const [hosts, setHosts] = useState<HostProfile[] | null>(null)
  const [answered, setAnswered] = useState<ReadonlyMap<string, BotLinkComputerAnswer[]>>(new Map())
  const [waitOver, setWaitOver] = useState(false)
  const discoveries = useRef(
    new Map<string, { client: RpcClient; epoch: string; controller: AbortController } | null>()
  )
  const deadlinePassed = useRef(false)
  const catalogLoaded = useRef(false)
  const catalogFailed = useRef(false)
  const hostIds = useMemo(() => (hosts ?? NO_HOSTS).map((host) => host.id), [hosts])
  const context = useRpcClientContext()
  const clients = useAllHostClients(hostIds)

  useEffect(() => {
    let live = true
    const cancelDiscoveries = () => {
      for (const [hostId, discovery] of discoveries.current) {
        if (discovery) {
          discovery.controller.abort()
          discoveries.current.delete(hostId)
        }
      }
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
      setWaitOver(true)
      setHosts((known) => known ?? NO_HOSTS)
    }, BOT_LINK_HOST_WAIT_MS)
    return () => {
      live = false
      clearTimeout(timer)
      cancelDiscoveries()
    }
  }, [])

  useEffect(() => {
    const record = (hostId: string, answers: BotLinkComputerAnswer[]) => {
      // A connection tick can arrive before React commits this answer.
      discoveries.current.set(hostId, null)
      setAnswered((previous) => new Map(previous).set(hostId, answers))
    }
    for (const [hostId, pending] of discoveries.current) {
      if (!pending || context.getRegisteredClient(hostId)) {
        continue
      }
      // A replacement can be between retries with no registered client or open promise.
      const state = context.getKnownState(hostId)
      if (state === 'disconnected' || (state === null && !context.hasPendingAcquisition(hostId))) {
        pending.controller.abort()
        record(hostId, [unreachable(hostId)])
      }
    }
    for (const entry of clients) {
      const previous = discoveries.current.get(entry.hostId)
      if (deadlinePassed.current || previous === null) {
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
        previous?.controller.abort()
        record(entry.hostId, [unreachable(entry.hostId)])
      } else if (entry.state === 'connected') {
        // A transport handoff can replace the connection while the first list is still in flight.
        const epoch = hostConnectionEpoch(entry.client)
        if (
          previous?.client === entry.client &&
          previous.epoch === epoch &&
          !previous.controller.signal.aborted
        ) {
          continue
        }
        previous?.controller.abort()
        const controller = new AbortController()
        discoveries.current.set(entry.hostId, { client: entry.client, epoch, controller })
        void readBotLinkComputerAnswers(entry.client, entry.hostId, {
          signal: controller.signal
        }).then((answers) => {
          if (
            controller.signal.aborted ||
            context.getRegisteredClient(entry.hostId) !== entry.client ||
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
          record(entry.hostId, answers)
        })
      }
    }
  }, [clients, context])

  const computers = useMemo(
    () =>
      new Map(
        (hosts ?? NO_HOSTS)
          .flatMap((host) => answered.get(host.id) ?? [unreachable(host.id)])
          .map((entry) => [entry.key, entry])
      ),
    [hosts, answered]
  )
  const ready = hosts !== null && (waitOver || hosts.every((host) => answered.has(host.id)))
  // Keyed on readiness, not the deadline: a deadline passing after every host answered must not
  // hand the resolver new answers, which would abort its open and start it again.
  const answers = useMemo(
    () =>
      ready
        ? withoutRelayedTwins([...computers.values()], botId).map(({ key, answer }) => ({
            hostId: key,
            answer
          }))
        : null,
    [ready, computers, botId]
  )

  return {
    hosts: hosts ?? NO_HOSTS,
    answers,
    computers,
    clientFor: context.getRegisteredClient,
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
