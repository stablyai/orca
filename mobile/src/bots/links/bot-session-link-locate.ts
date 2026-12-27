import { readWhileBotLinkConnected } from './bot-link-connection-read'
import type { BotLinkOpenTarget } from '../../../../src/shared/bots/links/bot-link-open-target'
import { hostConnectionEpoch, readHostStatusReply } from '../../query/host-status-query'
import { readProbedHostStatus } from '../../transport/connection/host-status-probe-operations'
import { BOTS_SESSION_LINKS_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  botLinkRoute,
  withoutRelayedTwins,
  type BotLinkComputerAnswer
} from './bot-link-host-reads'
import type { BotSessionLinkTarget } from './bot-link-target'
import { botHostChanged, type HostBot } from '../core/host-bots-read'
import { botHomeLinksRead } from '../core/host-bots-operations'
import {
  structuredOpenLocation,
  structuredSessionWorkers
} from '../../session/native-chat/agent-session/mobile-structured-session-open-rpc'
import { peerBoundRpcClient } from '../../worktree/execution-hosts/peer-bound-rpc-client'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'

type LocatedBot = {
  computer: BotLinkComputerAnswer
  bot: HostBot
  client: RpcClient
  current: () => boolean
  runtimeId?: string
}
export type LocatedBotSession = LocatedBot & {
  authority: BotLinkOpenTarget
  sessionId: string
  worktreeId: string
  itemId?: string
}
type BotSessionLocation =
  | { kind: 'open'; session: LocatedBotSession }
  | { kind: 'home'; home: LocatedBot }
  | { kind: 'update-needed'; home: LocatedBot; servingHost?: true }
  | { kind: 'failed'; home: LocatedBot; unverified?: boolean }

const readOptions = { timeoutMs: 5000, failWhenDisconnected: true, budgetSpansConnect: true }

/** Only paired clients supplied by the host catalog can answer; URL fields never provide a host or credentials. */
export async function locateBotSessionLink(
  target: BotSessionLinkTarget,
  computers: readonly BotLinkComputerAnswer[],
  clientFor: (pairedHostId: string) => RpcClient | null,
  signal?: AbortSignal,
  deadline = Infinity
): Promise<BotSessionLocation | { kind: 'missing' | 'ambiguous' }> {
  const location = (answer: BotSessionLocation) =>
    answer.kind === 'open' ? answer.session : answer.home
  let remaining = computers
  const matches = new Map<string | BotLinkComputerAnswer, BotSessionLocation>()
  let recoveryUntil: number | undefined
  while (remaining.length && !signal?.aborted) {
    const timeoutMs = Math.min(15_000, (recoveryUntil ?? deadline) - performance.now())
    const candidates = remaining.filter((entry) => {
      const previous = matches.get(botLinkRoute(entry) ?? entry)
      return (
        clientFor(entry.pairedHostId)?.getState() === 'connected' &&
        previous?.kind !== 'open' &&
        (previous?.kind !== 'home' ||
          !entry.runtimeId ||
          previous.home.runtimeId !== entry.runtimeId) &&
        (previous?.kind !== 'update-needed' || previous.servingHost)
      )
    })
    if (!candidates.length || timeoutMs <= 0) {
      break
    }
    const next = withoutRelayedTwins(candidates, target.botId)
    const answers = await locateOnComputers(next, target, clientFor, signal, timeoutMs)
    for (const [key, answer] of matches) {
      if (!location(answer).current()) {
        matches.delete(key)
      }
    }
    for (const answer of answers) {
      if (answer && location(answer).current()) {
        const { computer } = location(answer)
        const key = botLinkRoute(computer) ?? computer
        const prior = matches.get(key)
        if (answer.kind === 'failed' && prior && (prior.kind !== 'failed' || !prior.unverified)) {
          continue
        }
        if (answer.kind === 'open' || prior?.kind !== 'home') {
          matches.set(key, answer)
        }
      }
    }
    // A different route may have dropped while we waited. Only try each route once.
    const tried = new Set(next)
    remaining = remaining.filter((entry) => !tried.has(entry))
    recoveryUntil ??= Math.min(deadline, performance.now() + 15_000)
  }
  const [match] = matches.values()
  return matches.size === 1 && match ? match : { kind: matches.size > 1 ? 'ambiguous' : 'missing' }
}

function locateOnComputers(
  computers: readonly BotLinkComputerAnswer[],
  target: BotSessionLinkTarget,
  clientFor: (pairedHostId: string) => RpcClient | null,
  signal: AbortSignal | undefined,
  timeoutMs: number
) {
  return Promise.all(
    computers.map(async (computer): Promise<BotSessionLocation | null> => {
      const bot =
        computer.answer.kind === 'bots'
          ? computer.answer.bots.find((bot) => bot.id === target.botId)
          : null
      const paired = clientFor(computer.pairedHostId)
      if (signal?.aborted || !bot || !paired || paired.getState() !== 'connected') {
        return null
      }
      const epoch = hostConnectionEpoch(paired)
      const current = () =>
        !signal?.aborted &&
        clientFor(computer.pairedHostId) === paired &&
        paired.getState() === 'connected' &&
        hostConnectionEpoch(paired) === epoch
      const route =
        computer.executionHost === LOCAL_EXECUTION_HOST_ID
          ? paired
          : scopeRpcClientToExecutionHost(paired, computer.executionHost)
      const client = computer.peer ? peerBoundRpcClient(route, computer.peer) : route
      const home: LocatedBot = { computer, bot, client, current }
      let unverified = !computer.peer && computer.executionHost !== LOCAL_EXECUTION_HOST_ID
      const failed = (error?: unknown): BotSessionLocation => ({
        kind: 'failed',
        home,
        unverified: unverified || botHostChanged(error)
      })
      try {
        return await readWhileBotLinkConnected(
          paired,
          async (stageSignal) => {
            const options = {
              ...readOptions,
              signal: stageSignal,
              beforeSend: () => {
                if (!current() || stageSignal.aborted) {
                  throw new Error('Bot link lookup cancelled')
                }
              }
            }
            const serving = readProbedHostStatus(await readHostStatusReply(paired, options))?.status
              ?.capabilities
            if (!current()) {
              return null
            }
            if (!serving) {
              return failed()
            }
            if (!serving.includes(BOTS_SESSION_LINKS_RUNTIME_CAPABILITY)) {
              return { kind: 'update-needed', home, servingHost: true }
            }
            const probe = await readHostStatusReply(client, options)
            const { capabilities, hostDescriptor, runtimeId } =
              readProbedHostStatus(probe)?.status ?? {}
            if (!current()) {
              return null
            }
            if (!probe.ok) {
              return failed(probe.error)
            }
            const install = hostDescriptor?.installationId
            const checkRuntime =
              unverified || computer.separateRuntime || (computer.installationId && !install)
            if (
              !capabilities ||
              (install && computer.installationId && install !== computer.installationId) ||
              (checkRuntime && computer.runtimeId && runtimeId !== computer.runtimeId)
            ) {
              return { kind: 'failed', home, unverified: true }
            }
            unverified = false
            home.runtimeId = runtimeId
            if (!capabilities.includes(BOTS_SESSION_LINKS_RUNTIME_CAPABILITY)) {
              return { kind: 'update-needed', home }
            }
            const links = await botHomeLinksRead.request(client, undefined, options)
            const reply = botHomeLinksRead.interpret(links)
            if (!current()) {
              return null
            }
            if (!reply.accepted) {
              return failed(!links.ok && links.error)
            }
            const link = reply.value[bot.folderWorkspaceId]?.find(
              (link) =>
                link.source === target.conversation.source &&
                link.externalId === target.conversation.externalId &&
                link.bot?.botId === bot.id
            )
            if (!link) {
              return { kind: 'home', home }
            }
            let workerDispatchId: string | undefined
            let sessionId = link.sessionId
            let itemId = target.sessionId === sessionId ? target.itemId : undefined
            if (target.sessionId && target.sessionId !== sessionId) {
              const workers = structuredSessionWorkers.interpret(
                await structuredSessionWorkers.request(client, { session: sessionId }, options)
              )
              if (!current()) {
                return null
              }
              const worker = workers.workers.find(
                (worker) =>
                  worker.host === 'local' &&
                  worker.chatSessionId === target.sessionId &&
                  worker.worktreeId
              )
              if (worker) {
                workerDispatchId = worker.dispatchId
                sessionId = target.sessionId
                itemId = target.itemId
              }
            }
            const located = structuredOpenLocation.interpret(
              await structuredOpenLocation.request(
                client,
                { address: `orca_session_id:${sessionId}` },
                options
              )
            )
            if (!current()) {
              return null
            }
            const location = located.location
            return location?.kind === 'chat' && location.sessionId === sessionId
              ? {
                  kind: 'open',
                  session: {
                    ...home,
                    authority: {
                      botId: target.botId,
                      conversation: target.conversation,
                      leadSessionId: link.sessionId,
                      sessionId,
                      worktreeId: location.worktreeId,
                      ...(itemId ? { itemId } : {}),
                      ...(workerDispatchId ? { workerDispatchId } : {})
                    },
                    sessionId,
                    worktreeId: location.worktreeId,
                    ...(itemId ? { itemId } : {})
                  }
                }
              : { kind: 'home', home }
          },
          { signal, timeoutMs }
        )
      } catch (error) {
        return current() ? failed(error) : null
      }
    })
  )
}
