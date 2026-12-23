import * as z from 'zod'
import type { BotLinkHostAnswers } from './use-bot-link-host-answers'
import { readHostStatusReply } from '../query/host-status-query'
import { readProbedHostStatus } from '../transport/connection/host-status-probe-operations'
import { botPlaceClient } from './use-open-bot-home'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { liveAlternate, type BotLinkComputerAnswer } from './bot-link-host-reads'
import { waitForRpcClientReconnected } from '../transport/rpc/rpc-client-reconnect-wait'
import { botListEpoch, botRelayFeed, readHostBots, relayInstall } from './host-bots-read'
import {
  resolveBotLink,
  type BotLinkResolution,
  type AccessRequestRedeemOutcome
} from '../../../src/shared/bots/bot-link-resolution'

type Routes = Pick<BotLinkHostAnswers, 'computers' | 'clientFor'>
type RedeemedBot = {
  botId: string
  resolution: BotLinkResolution
}

const redeemOutcomeSchema = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('redeemed'), botId: z.string().min(1) }),
  z.looseObject({ kind: z.literal('not-here') }),
  z.looseObject({ kind: z.literal('not-owner') }),
  z.looseObject({ kind: z.literal('expired') }),
  z.looseObject({ kind: z.literal('unsupported') }),
  z.looseObject({ kind: z.literal('failed') })
])

const accessRequestRedeem = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.access.redeem-or-skip',
    method: 'bots.access.redeem',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-access-redeem', redeemOutcomeSchema)
  })
)

/** Asks one host to open an owner's "Review in Orca" link; the host spends the token only for a bot it has. */
export async function redeemBotAccessRequest(
  key: string,
  token: string,
  signal: AbortSignal,
  routes: Routes
): Promise<AccessRequestRedeemOutcome<RedeemedBot>> {
  const preferred = routes.computers.get(key)
  if (!preferred || signal.aborted) {
    return { kind: 'failed' }
  }
  let computer =
    routes.clientFor(preferred.pairedHostId)?.getState() === 'connected'
      ? preferred
      : (liveAlternate(preferred, routes) ?? preferred)
  function bind(entry: BotLinkComputerAnswer) {
    const paired = routes.clientFor(entry.pairedHostId)
    if (!paired) {
      return
    }
    const client = botPlaceClient(paired, entry)
    const feed = () => botRelayFeed(client)
    const epoch = () => botListEpoch(client, entry.executionHost, feed())
    const expected = entry.installationId ?? relayInstall(feed(), entry.executionHost)
    let verifiedEpoch = entry.installationEpoch
    const valid = (checking = false) => {
      if (
        signal.aborted ||
        routes.clientFor(entry.pairedHostId) !== paired ||
        paired.getState() === 'auth-failed'
      ) {
        return false
      }
      // Disconnect clears the feed. Only a new snapshot can remove or replace this server.
      const current = feed()
      if (!current?.getAllSnapshot()) {
        return checking || !verifiedEpoch || verifiedEpoch === epoch()
      }
      const install = relayInstall(current, entry.executionHost)
      if (install === null && expected) {
        // Older relay inventories lack IDs. Trust the scoped status only for the same connection.
        return checking || verifiedEpoch === epoch()
      }
      return install !== undefined && (!expected || expected === install)
    }
    // Without live inventory, verify a new connection even after the token has been spent.
    const revalidate = async () => {
      if (!verifiedEpoch || !expected || !valid(true) || paired.getState() !== 'connected') {
        return false
      }
      const current = epoch()
      const status = await readHostStatusReply(client, {
        signal,
        timeoutMs: 5000,
        failWhenDisconnected: true,
        budgetSpansConnect: true
      })
        .then((reply) => readProbedHostStatus(reply)?.status)
        .catch(() => null)
      if (
        status?.hostDescriptor?.installationId !== expected ||
        (entry.separateRuntime && entry.runtimeId && entry.runtimeId !== status.runtimeId) ||
        current !== epoch()
      ) {
        return false
      }
      verifiedEpoch = current
      return valid()
    }
    return { entry, paired, client, valid, epoch, revalidate }
  }
  type Route = NonNullable<ReturnType<typeof bind>>
  let original = bind(computer)
  if (!original || (!original.valid() && !(await original.revalidate()))) {
    return { kind: 'failed' }
  }
  let sent = false
  const firstEpoch = original.epoch()
  const spend = (route: Route) =>
    accessRequestRedeem.request(
      route.client,
      { token },
      {
        signal,
        failWhenDisconnected: true,
        beforeSend: () => {
          if (!route.valid() || route.paired.getState() !== 'connected') {
            throw new Error('Bot link host disconnected')
          }
          sent = true
        }
      }
    )
  let botId: string
  try {
    let result
    try {
      result = await spend(original)
    } catch {
      // Delivery is uncertain after beforeSend. Never spend the token twice on the same installation.
      if (
        sent ||
        !original.valid(true) ||
        (original.paired.getState() === 'connected' && original.epoch() === firstEpoch)
      ) {
        return { kind: 'failed' }
      }
      const alternate = liveAlternate(computer, routes)
      const fallback = alternate && bind(alternate)
      if (fallback?.valid()) {
        original = fallback
        computer = fallback.entry
      } else if (
        !(await waitForRpcClientReconnected(original.paired, 5000, signal)) ||
        (!original.valid() && !(await original.revalidate()))
      ) {
        return { kind: 'failed' }
      }
      result = await spend(original)
    }
    const reply = accessRequestRedeem.interpret(result)
    if (!reply.accepted) {
      return { kind: 'failed' }
    }
    if (reply.value.kind !== 'redeemed') {
      return reply.value
    }
    botId = reply.value.botId
  } catch {
    return { kind: 'failed' }
  }

  // The token is spent. Only the same installation can supply a missing bot.
  type Answer = BotLinkComputerAnswer['answer']
  const hasBot = (answer: Answer) =>
    answer.kind === 'bots' && answer.bots.some((bot) => bot.id === botId)
  const read = async (
    { entry, client, valid, revalidate }: Route,
    refresh = false
  ): Promise<Answer> => {
    if (!valid() && !(await revalidate())) {
      return { kind: 'unreachable' }
    }
    const current = () => valid() && client.getState() === 'connected'
    if (!refresh && valid() && hasBot(entry.answer)) {
      return entry.answer
    }
    if (!current()) {
      return { kind: 'unreachable' }
    }
    const result = await readHostBots(
      client,
      entry.key,
      { signal, timeoutMs: 5000, failWhenDisconnected: true, budgetSpansConnect: true },
      current
    )
    if (
      entry.installationId &&
      result.kind === 'bots' &&
      result.listedInstallationId &&
      entry.installationId !== result.listedInstallationId
    ) {
      return { kind: 'unreadable' }
    }
    return result
  }
  let route = original
  const epoch = original.epoch()
  let answer = await read(original)
  const offline = original.paired.getState() !== 'connected'
  const absent = answer.kind === 'bots' && !hasBot(answer)
  if (
    !signal.aborted &&
    (absent ||
      answer.kind === 'unreadable' ||
      answer.kind === 'unreachable' ||
      (hasBot(answer) && (offline || !original.valid())))
  ) {
    const alternate = liveAlternate(computer, routes, botId)
    const other = alternate && bind(alternate)
    if (other) {
      // A stale listing cannot overturn a fresh absence. Ask the twin to confirm the bot.
      const next = await read(other, absent)
      if (next.kind === 'bots' || answer.kind !== 'bots') {
        route = other
        answer = next
      }
    } else if (
      !absent &&
      !hasBot(answer) &&
      original.valid(true) &&
      (offline || original.epoch() !== epoch) &&
      (await waitForRpcClientReconnected(original.paired, 5000, signal))
    ) {
      answer = await read(original)
    }
  }
  if (!route.valid()) {
    answer = { kind: 'unreachable' }
  }
  return {
    kind: 'redeemed',
    botId,
    resolution: resolveBotLink(botId, [{ hostId: route.entry.key, answer }])
  }
}
