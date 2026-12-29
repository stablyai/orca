// Authoritative host provenance extraction for target-selection and bot-setup changes.
import type * as ps from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection as TargetSel } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { botOfCaller, botOfToken, type BotCallerRuntime } from '../../../bots/access/bot-of-caller'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RpcContext } from '../core'
import { getActiveRpcAgentSessionId } from './active-call'
import { isAgentRpcCaller } from './rpc-caller-identity'

export type ChangeOriginContext = Pick<
  RpcContext,
  'caller' | 'pairedDeviceId' | 'plugin' | 'orchestrationCompatibilityEvidence'
> & {
  runtime?: {
    parts?: Partial<BotCallerRuntime['parts']>
    lookAround?: BotCallerRuntime['lookAround']
  }
}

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
  const bots =
    typeof rt?.parts?.bots?.records?.enabled === 'function' ? rt.parts.bots.records : null
  const botOf = (id: string) =>
    bots && rt?.lookAround
      ? botOfCaller(
          { parts: { bots: { records: bots } }, lookAround: rt.lookAround },
          id,
          undefined
        )
      : null
  const tok = botToken?.trim()
  const tokRes =
    tok && bots
      ? (opts?.botOfTokenFn ?? botOfToken)({ parts: { bots: { records: bots } } }, tok, undefined)
      : null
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

export const stripTargetMeta = (t: TargetSel): TargetSel => ({
  agent: t.agent,
  ...(t.options && { options: t.options }),
  ...(t.permissionMode && { permissionMode: t.permissionMode })
})
