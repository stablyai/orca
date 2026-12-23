import * as z from 'zod'
import type { BotLinkHostAnswers } from './use-bot-link-host-answers'
import { botPlaceClient } from './use-open-bot-home'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { liveAlternate, type BotLinkComputerAnswer } from './bot-link-host-reads'
import { waitForRpcClientReconnected } from '../transport/rpc/rpc-client-reconnect-wait'
import { botListEpoch, botRelayFeeds, readHostBots, relayInstall } from './host-bots-read'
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
  const computer =
    routes.clientFor(preferred.pairedHostId)?.getState() === 'connected'
      ? preferred
      : (liveAlternate(preferred, routes) ?? preferred)
  function bind(entry: BotLinkComputerAnswer) {
    const paired = routes.clientFor(entry.pairedHostId)
    if (!paired) {
      return
    }
    const client = botPlaceClient(paired, entry)
    const feed = () => botRelayFeeds.get(client)
    const expected = entry.installationId ?? relayInstall(feed(), entry.executionHost)
    const valid = () => {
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
        return true
      }
      const install = relayInstall(current, entry.executionHost)
      return install !== undefined && (!expected || expected === install)
    }
    return {
      entry,
      paired,
      client,
      valid,
      epoch: () => botListEpoch(client, entry.executionHost, feed())
    }
  }
  const original = bind(computer)
  if (!original?.valid()) {
    return { kind: 'failed' }
  }
  let botId: string
  try {
    const reply = accessRequestRedeem.interpret(
      await accessRequestRedeem.request(original.client, { token }, { signal })
    )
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
  type Route = NonNullable<ReturnType<typeof bind>>
  type Answer = BotLinkComputerAnswer['answer']
  const hasBot = (answer: Answer) =>
    answer.kind === 'bots' && answer.bots.some((bot) => bot.id === botId)
  const read = async ({ entry, client, valid }: Route): Promise<Answer> => {
    const current = () => valid() && client.getState() === 'connected'
    if (valid() && hasBot(entry.answer)) {
      return entry.answer
    }
    if (!current()) {
      return { kind: 'unreachable' }
    }
    return readHostBots(
      client,
      entry.key,
      { signal, timeoutMs: 5000, failWhenDisconnected: true, budgetSpansConnect: true },
      current
    )
  }
  let route = original
  const epoch = original.epoch()
  let answer = await read(original)
  const offline = original.paired.getState() !== 'connected'
  if (
    !signal.aborted &&
    (answer.kind === 'unreadable' ||
      answer.kind === 'unreachable' ||
      (hasBot(answer) && (offline || !original.valid())))
  ) {
    const alternate = liveAlternate(computer, routes, botId)
    const other = alternate && bind(alternate)
    if (other) {
      const next = await read(other)
      // A fresh absence wins, but a failed twin must not discard a confirmed offline Home.
      if (next.kind === 'bots' || !hasBot(answer)) {
        route = other
        answer = next
      }
    } else if (
      !hasBot(answer) &&
      original.valid() &&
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
