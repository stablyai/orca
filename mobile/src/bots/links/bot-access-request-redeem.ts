import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import * as z from 'zod'
import { BOT_ACCESS_LINK_COPY } from '../../../../src/shared/bots/access/bot-access-link-copy'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { LogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { BOTS_DISABLED_CODE } from '../../../../src/shared/bots-switch'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '../../../../src/shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { RUNTIME_RPC_QUEUE_OVERLOAD_CODE } from '../../../../src/shared/remote-runtime/remote-runtime-client-error-classification'
import type { BotLinkHostAnswers } from './use-bot-link-host-answers'
import { connectionHostStatus, readHostStatusReply } from '../../query/host-status-query'
import { readProbedHostStatus } from '../../transport/connection/host-status-probe-operations'
import { botPlaceClient } from '../chats/use-open-bot-home'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { liveAlternate, type BotLinkComputerAnswer } from './bot-link-host-reads'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { isRelayRedeemRefusal } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { waitForRpcClientReconnected } from '../../transport/rpc/rpc-client-reconnect-wait'
import { botListEpoch, botRelayFeed, readHostBots, relayInstall } from '../core/host-bots-read'
import {
  resolveBotLink,
  type BotLinkResolution,
  type AccessRequestRedeemOutcome
} from '../../../../src/shared/bots/links/bot-link-resolution'

// Navigation has no delivery acknowledgement. Keep the receipt until expiry, never the token.
const pending = new Map<string, { botId: string; runtime: string; expires: number }>()

type Routes = Pick<BotLinkHostAnswers, 'computers' | 'clientFor'> & {
  replies: Map<string, RpcResponse>
}

const REFUSED_BEFORE_REDEMPTION = new Set([
  'forbidden',
  'method_not_found',
  'unauthorized',
  'phone_pass_required',
  'invalid_argument',
  'runtime_environment_changed',
  'runtime_source_mismatch',
  BOTS_DISABLED_CODE,
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  RUNTIME_RPC_QUEUE_OVERLOAD_CODE
])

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
): Promise<
  AccessRequestRedeemOutcome<{ botId: string; resolution: BotLinkResolution; runtimeId?: string }>
> {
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
    let { executionHost, peer, installationEpoch: verifiedEpoch, runtimeId } = entry
    const client = botPlaceClient(paired, entry)
    const envelope = peer ? { expectedPeerFingerprint: peer } : undefined
    const send = { signal, failWhenDisconnected: true, envelope }
    const read = { ...send, timeoutMs: 5000, budgetSpansConnect: true }
    const feed = () => botRelayFeed(client)
    const epoch = () => botListEpoch(client, executionHost, feed())
    const expected = entry.installationId ?? relayInstall(feed(), executionHost)
    const listed = () =>
      executionHost === LOCAL_EXECUTION_HOST_ID ||
      (expected && relayInstall(feed(), executionHost) === expected)
    const bound = () => routes.clientFor(entry.pairedHostId) === paired
    const valid = (checking = false) => {
      if (!bound() || signal.aborted || paired.getState() === 'auth-failed') {
        return false
      }
      if (entry.separateRuntime && entry.runtimeId && !checking && verifiedEpoch !== epoch()) {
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
    const revalidate = async () => {
      if (!verifiedEpoch || !expected || !valid(true) || paired.getState() !== 'connected') {
        return false
      }
      const current = epoch()
      const status = await readHostStatusReply(client, read)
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
      runtimeId = status.runtimeId
      return valid()
    }
    const runtime = (id = runtimeId, host = expected) => host && id && JSON.stringify([host, id])
    return { entry, paired, client, send, read, valid, epoch, revalidate, bound, runtime, listed }
  }
  type Route = NonNullable<ReturnType<typeof bind>>
  const verify = (route: Route) =>
    route.entry.installationEpoch && !route.entry.peer && !route.listed()
  let original = bind(computer)
  if (!original || (!original.valid() && !(await original.revalidate()))) {
    return { kind: 'failed' }
  }
  type Answer = BotLinkComputerAnswer['answer']
  const hasBot = (answer: Answer, botId: string) =>
    answer.kind === 'bots' && answer.bots.some((bot) => bot.id === botId)
  const digest = bytesToHex(sha256(token))
  const receipt = pending.get(digest)
  if (receipt && receipt.expires > Date.now()) {
    const { botId, runtime } = receipt
    if ((verify(original) && !(await original.revalidate())) || original.runtime() !== runtime) {
      return { kind: hasBot(computer.answer, botId) ? 'failed' : 'not-here' }
    }
    const answer = await readHostBots(original.client, computer.key, original.read, original.valid)
    const boundId = computer.peer ? computer.installationId : null
    if (
      answer.kind !== 'bots' ||
      !answer.listedRuntimeId ||
      original.runtime(answer.listedRuntimeId, answer.listedInstallationId ?? boundId) !== runtime
    ) {
      return { kind: 'failed' }
    }
    const resolution = resolveBotLink(botId, [{ hostId: computer.key, answer }])
    return resolution.kind === 'open'
      ? { kind: 'redeemed', botId, resolution, runtimeId: answer.listedRuntimeId }
      : { kind: 'not-here' }
  }
  async function spend(route: Route) {
    const listed = route.runtime()
    const cached = routes.replies.get(route.entry.key) ?? (listed && routes.replies.get(listed))
    if (cached) {
      return cached
    }
    if (verify(route) && !(await route.revalidate())) {
      return null
    }
    const runtime = route.runtime()
    if (runtime && runtime !== listed && routes.replies.has(runtime)) {
      return routes.replies.get(runtime)
    }
    let result: RpcResponse
    let capabilities: readonly string[] | undefined
    let attempted = false
    const beforeSend = () => {
      if (!route.valid() || route.paired.getState() !== 'connected') {
        throw new LogicalClientCutoverError()
      }
      capabilities = connectionHostStatus(route.paired)?.status.capabilities
      attempted = true
    }
    try {
      const onFrameRefused = () => {
        attempted = false
      }
      const options = { ...route.send, beforeSend, onFrameRefused }
      result = await accessRequestRedeem.request(route.client, { token }, options)
    } catch (error) {
      // A lost acknowledgement must stop the whole scan, including other computers.
      if (attempted || signal.aborted) {
        throw error
      }
      return null
    }
    if (
      !result.ok &&
      !REFUSED_BEFORE_REDEMPTION.has(result.error.code) &&
      !isRelayRedeemRefusal(result.error.data, route.entry.executionHost, capabilities)
    ) {
      throw new Error(BOT_ACCESS_LINK_COPY.failed)
    }
    // The host account answers for every path to this process. A transport refusal belongs to one.
    const answered = result.ok && route.runtime(result._meta?.runtimeId)
    routes.replies.set(answered || route.entry.key, result)
    return result
  }
  const firstEpoch = original.epoch()
  let result = await spend(original)
  if (!result) {
    const alternate = liveAlternate(computer, routes)
    const fallback = alternate && bind(alternate)
    if (fallback?.valid()) {
      original = fallback
    } else if (
      !original.bound() ||
      (original.paired.getState() === 'connected' && original.epoch() === firstEpoch) ||
      !(await waitForRpcClientReconnected(original.paired, 5000, signal)) ||
      (!original.valid() && !(await original.revalidate()))
    ) {
      return { kind: 'failed' }
    }
    result = await spend(original)
  }
  if (!result?.ok) {
    return { kind: 'failed' }
  }
  const reply = accessRequestRedeem.interpret(result)
  if (!reply.accepted) {
    throw new Error(BOT_ACCESS_LINK_COPY.failed)
  }
  if (reply.value.kind !== 'redeemed') {
    return reply.value
  }
  const { botId } = reply.value
  const runtimeId = result._meta?.runtimeId
  const runtime = original.runtime(runtimeId)
  if (runtime) {
    const now = Date.now()
    for (const [key, prior] of pending) {
      if (prior.expires > now) {
        break
      }
      pending.delete(key)
    }
    pending.set(digest, { runtime, botId, expires: now + 300_000 })
  }

  // The token is spent. Only the same installation can supply a missing bot.
  const lookup = async (route: Route, refresh = false): Promise<Answer> => {
    const { entry, client, valid, revalidate, listed } = route
    if (!valid() && !(await revalidate())) {
      return { kind: 'unreachable' }
    }
    const changed = runtime !== route.runtime() || (runtimeId && runtimeId !== entry.runtimeId)
    if (!changed && !refresh && listed() && hasBot(entry.answer, botId)) {
      return entry.answer
    }
    const current = () => valid() && client.getState() === 'connected'
    const result = current()
      ? await readHostBots(client, entry.key, route.read, current)
      : { kind: 'unreachable' as const }
    if (result.kind !== 'bots') {
      return result
    }
    const { listedRuntimeId, listedInstallationId: id } = result
    return (id && entry.installationId && id !== entry.installationId) ||
      (listedRuntimeId && runtimeId && listedRuntimeId !== runtimeId)
      ? { kind: 'unreadable' }
      : result
  }
  let route = original
  const epoch = original.epoch()
  let answer = await lookup(original)
  const offline = original.paired.getState() !== 'connected'
  const missing = !hasBot(answer, botId)
  const interrupted = missing || offline || !original.valid()
  if (interrupted && !signal.aborted && answer.kind !== 'no-capability') {
    const alternate = liveAlternate(original.entry, routes, botId)
    const other = alternate && bind(alternate)
    if (other) {
      // A stale listing cannot overturn a fresh absence. Ask the twin to confirm the bot.
      const next = await lookup(other, missing && answer.kind === 'bots')
      if (next.kind === 'bots' || answer.kind !== 'bots') {
        route = other
        answer = next
      }
    } else if (
      missing &&
      answer.kind !== 'bots' &&
      original.valid(true) &&
      (offline || original.epoch() !== epoch) &&
      (await waitForRpcClientReconnected(original.paired, 5000, signal))
    ) {
      answer = await lookup(original)
    }
  }
  if (!route.valid()) {
    answer = { kind: 'unreachable' }
  }
  const resolution = resolveBotLink(botId, [{ hostId: route.entry.key, answer }])
  return { kind: 'redeemed', botId, resolution, runtimeId }
}
