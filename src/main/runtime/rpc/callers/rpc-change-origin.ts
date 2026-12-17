// Authoritative host provenance extraction for target-selection and bot-setup changes.
import * as ps from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection as TargetSel } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { botOfCaller, botOfToken, type BotCallerRuntime } from '../../../bots/bot-of-caller'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RpcContext } from '../core'
import { getActiveRpcAgentSessionId } from './active-call'
import { isAgentRpcCaller } from './rpc-caller-identity'

export type ChangeOriginContext = Pick<
  RpcContext,
  'caller' | 'pairedDeviceId' | 'plugin' | 'orchestrationCompatibilityEvidence'
> & { runtime?: Partial<BotCallerRuntime> }

type Opts = { now?: number; botOfTokenFn?: typeof botOfToken }

function resolveOrigin(
  ctx: ChangeOriginContext,
  surface: 'composer' | 'settings',
  botToken?: string,
  opts?: Opts
): ps.AgentSessionChangeOrigin {
  const at = opts?.now ?? Date.now()
  if (ctx.plugin !== undefined || !ctx.caller) {
    return { at }
  }
  const via = isAgentRpcCaller(ctx.caller) ? ('cli' as const) : surface
  const dev =
    ctx.pairedDeviceId?.trim() || (ctx.caller.kind === 'paired-device' ? ctx.caller.deviceId : '')
  if (dev || via !== 'cli') {
    return { at, via, ...(dev && { by: { kind: 'device', deviceId: dev } }) }
  }
  const claimed =
    ctx.orchestrationCompatibilityEvidence?.agentSessionId ?? getActiveRpcAgentSessionId()
  const host = getStructuredAgentSessionHost()
  const sid = claimed && host?.deps.store.getRecord(claimed) ? claimed : undefined
  const rt = ctx.runtime
  const bots = typeof rt?.bots?.enabled === 'function' ? rt.bots : null
  const botOf = (id: string) =>
    bots && rt?.lookAround ? botOfCaller({ bots, lookAround: rt.lookAround }, id, undefined) : null
  const tok = botToken?.trim()
  const tokRes = tok && bots ? (opts?.botOfTokenFn ?? botOfToken)({ bots }, tok, undefined) : null
  if (tokRes?.kind === 'bot') {
    const same = sid && botOf(sid)?.id === tokRes.bot.id
    return { at, via, by: { kind: 'bot', botId: tokRes.bot.id, ...(same && { sessionId: sid }) } }
  }
  if (!sid) {
    return { at, via }
  }
  const bot = botOf(sid)
  return {
    at,
    via,
    by: bot ? { kind: 'bot', botId: bot.id, sessionId: sid } : { kind: 'session', sessionId: sid }
  }
}

export const changeOriginOf = (
  ctx: ChangeOriginContext,
  surface: 'composer' | 'settings',
  opts?: Opts
) => resolveOrigin(ctx, surface, undefined, opts)
export const botUpdateChangeOriginOf = (
  ctx: ChangeOriginContext,
  params: { botToken?: string },
  opts?: Opts
) => resolveOrigin(ctx, 'settings', params.botToken, opts)

export type AdmittedTargetOrigin = {
  defaultFollow: boolean
  changedBy?: ps.AgentSessionChangeOrigin
}
type OriginRec = {
  sessionId?: string
  stagedTargetSelection?: ps.StructuredAgentSessionStagedTargetSelection
}
const admittedOrigins = new Map<string, AdmittedTargetOrigin>()

export const stripTargetMeta = (t: TargetSel): TargetSel => ({
  agent: t.agent,
  ...(t.options && { options: t.options }),
  ...(t.permissionMode && { permissionMode: t.permissionMode })
})

export function recordAdmittedTargetOrigin(
  rec: OriginRec | null | undefined,
  opId?: string,
  target?: TargetSel
): void {
  if (!rec?.sessionId || !opId || !target) {
    return
  }
  const st = rec.stagedTargetSelection
  const k = `${rec.sessionId}\0${opId}`
  const match = st !== undefined && ps.structuredTargetSelectionsEqual(target, st)
  admittedOrigins.delete(k)
  admittedOrigins.set(k, {
    defaultFollow: match && ps.isExternalStagedTarget(st),
    ...(match && st.changedBy ? { changedBy: st.changedBy } : {})
  })
  if (admittedOrigins.size > 512) {
    admittedOrigins.delete(admittedOrigins.keys().next().value!)
  }
}

export function takeAdmittedTargetOrigin(
  sid: string,
  sub?: { clientMessageId: string; queuedMessageId?: string }
): AdmittedTargetOrigin | undefined {
  for (const id of [sub?.queuedMessageId, sub?.clientMessageId]) {
    const hit = id ? admittedOrigins.get(`${sid}\0${id}`) : undefined
    if (hit) {
      admittedOrigins.delete(`${sid}\0${id}`)
      return hit
    }
  }
  return undefined
}

export const clearAdmittedTargetOrigins = (sid: string): void =>
  admittedOrigins.forEach((_, k) => void (k.startsWith(`${sid}\0`) && admittedOrigins.delete(k)))
