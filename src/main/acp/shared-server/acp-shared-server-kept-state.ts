import type { ProviderRelayKeepSpec } from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { jsonRpcAnswerId, jsonRpcResultOf } from '../../provider-relay/relayed-json-rpc-lines'
import type { ProviderRelayAckFloor } from '../../provider-relay/relayed-provider-output'
import {
  ACP_PROTOCOL_VERSION,
  InitializeResponseSchema,
  type InitializeResponse
} from '../generated/acp-protocol.generated'
import type { AcpInheritedCut, AcpRelayAckFloor } from '../process/acp-relay-ack-floor'
import { AcpRelayTurns } from '../process/acp-relay-turns'
import { acpSessionUpdateFields } from '../process/acp-session-update-fields'
import { AcpRelayItemContinuation } from '../process/acp-relay-item-continuation'
import { acpRelayWorkMarkers } from '../process/acp-relay-work-markers'
import { keptAcpSessionStart, type AcpSessionStarted } from '../protocol/acp-session-setup'
import type { AcpSharedServerRelayBinding } from './acp-shared-server-types'

export const SHARED_SESSION_STARTS = ['session/new', 'session/load', 'session/resume']
const STATE_UPDATES = ['config_option_update', 'current_mode_update', 'available_commands_update']
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Per-session daemon keep spec for a shared ACP server; holds start/state without any sidecar. */
export const acpSharedRelayKeepSpec = (specKey: string): ProviderRelayKeepSpec => ({
  answers: [...SHARED_SESSION_STARTS, 'session/set_config_option'],
  lines: STATE_UPDATES.flatMap((k) => [`"sessionUpdate":"${k}"`, `"sessionUpdate": "${k}"`]),
  outstanding: ['session/prompt'],
  requests: ['authenticate', 'session/set_model', 'session/load', 'session/resume'],
  note: specKey,
  perSession: true
})

/** Bundles markers, composite ack floor, keep spec, and durable gate for spawn or reattach. */
export function createSharedRelayLaunchKeep(agent: string, specKey: string) {
  const ackFloor = new AcpSharedCompositeAckFloor()
  const continuation = new AcpRelayItemContinuation(false, ackFloor.inheritCuts)
  let durableCheck: (force: boolean) => Promise<boolean> = async () => true
  return {
    markers: { ...acpRelayWorkMarkers(agent), agent: `acp-shared:${agent}`, ackFloor: () => ackFloor, continuation },
    keep: acpSharedRelayKeepSpec(specKey),
    durable: (force: boolean) => durableCheck(force),
    bind: (chatKey: string, relayId: string, child: RelayedProviderChild, reattached: boolean): AcpSharedServerRelayBinding => ({
      chatKey,
      relayId,
      child,
      ackFloor,
      reattached,
      bindDurable: (fn) => (durableCheck = fn)
    })
  }
}

export type KeptSharedSession = {
  started: AcpSessionStarted
  updates: { sessionId: string; update: Record<string, unknown> }[]
}

export type ParsedKeptSharedServer = {
  requestFloor: number
  specKey: string | null
  initialize: InitializeResponse | null
  authMethodId: string | null
  sessions: Map<string, KeptSharedSession>
}

const parseJson = (line: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(line)
    return isRecord(v) ? v : null
  } catch {
    return null
  }
}

function readReqParam(lines: readonly string[], method: string, key: string): string | null {
  for (const line of lines) {
    const m = parseJson(line)
    const val = m?.method === method && isRecord(m.params) ? m.params[key] : undefined
    if (typeof val === 'string' && val.length > 0) {
      return val
    }
  }
  return null
}

/** Reads per-session start/state from the daemon's in-memory kept lines on a shared relay attach. */
export function parseKeptSharedServer(child: RelayedProviderChild): ParsedKeptSharedServer {
  const attach = child.attachResult
  const starts = new Map<string, { method: string; result: unknown; seq: number }>()
  const updates = new Map<string, { seq: number; update: Record<string, unknown> }[]>()
  const models = new Map<string, { seq: number; id: string }>()
  let authMethodId: string | null = null
  const addUpd = (sid: string, seq: number, update: Record<string, unknown>) =>
    updates.set(sid, [...(updates.get(sid) ?? []), { seq, update }])
  for (const { seq, name } of attach?.kept ?? []) {
    const lines = child.kept.at(seq)
    if (lines.length === 0) {
      continue
    }
    if (name === 'q:authenticate') {
      authMethodId = readReqParam(lines, 'authenticate', 'methodId') ?? authMethodId
      continue
    }
    const at = name.lastIndexOf(':')
    const [base, sid] = at > 1 ? [name.slice(0, at), name.slice(at + 1)] : ['', '']
    if (!sid) {
      continue
    }
    if (base === 'q:session/set_model') {
      const id = readReqParam(lines, 'session/set_model', 'modelId')
      if (id && (!models.has(sid) || seq > models.get(sid)!.seq)) {
        models.set(sid, { seq, id })
      }
    } else if (base === 'a:session/set_config_option') {
      const res = lines.map(jsonRpcResultOf).find((v) => isRecord(v) && Array.isArray(v.configOptions))
      if (isRecord(res)) {
        addUpd(sid, seq, { sessionUpdate: 'config_option_update', configOptions: res.configOptions })
      }
    } else if (base.startsWith('a:') && SHARED_SESSION_STARTS.includes(base.slice(2))) {
      const result = lines.map(jsonRpcResultOf).find((v) => v !== undefined)
      if (result !== undefined && (!starts.has(sid) || seq > starts.get(sid)!.seq)) {
        starts.set(sid, { method: base.slice(2), result, seq })
      }
    } else if (base.startsWith('l:')) {
      const msg = lines.map(parseJson).find((m) => m?.method === 'session/update' && isRecord(m.params))
      const u = msg && isRecord(msg.params) ? msg.params.update : null
      if (isRecord(u) && typeof u.sessionUpdate === 'string' && STATE_UPDATES.includes(u.sessionUpdate)) {
        addUpd(sid, seq, u)
      }
    }
  }
  const init = InitializeResponseSchema.safeParse(jsonRpcResultOf(child.initializeLine))
  const sessions = new Map<string, KeptSharedSession>()
  for (const [sid, start] of starts) {
    const model = models.get(sid)
    const res = isRecord(start.result) ? start.result : null
    const resModels = res && isRecord(res.models) ? res.models : null
    const patched =
      res && resModels && model && model.seq > start.seq
        ? { ...start, sessionId: sid, result: { ...res, models: { ...resModels, currentModelId: model.id } } }
        : { ...start, sessionId: sid }
    const started = keptAcpSessionStart(patched, sid)
    if (started) {
      const list = (updates.get(sid) ?? [])
        .filter((e) => e.seq > start.seq)
        .sort((a, b) => a.seq - b.seq)
        .map((e) => ({ sessionId: sid, update: e.update }))
      sessions.set(sid, { started, updates: list })
    }
  }
  child.kept.drop()
  return {
    requestFloor: attach?.maxClientRequestId ?? 0,
    specKey: attach?.launchNote ?? null,
    initialize: init.success && init.data.protocolVersion === ACP_PROTOCOL_VERSION ? init.data : null,
    authMethodId,
    sessions
  }
}

/** Composes existing per-session AcpRelayTurns/AcpRelayAckFloor instances into one shared-server floor. */
export class AcpSharedCompositeAckFloor implements ProviderRelayAckFloor {
  readonly namesEveryAck = true
  readonly keepsHeldReplay = true
  private readonly sessions = new Map<string, { turns: AcpRelayTurns; floor: AcpRelayAckFloor }>()
  private readonly promptToSession = new Map<number, string>()
  private wakeAck: (() => void) | null = null
  currentSeq = 0
  earliestUnrouted: () => number | null = () => null

  private entry(sid: string) {
    let e = this.sessions.get(sid)
    if (!e) {
      const turns = new AcpRelayTurns()
      const floor = turns.ackFloor()
      if (this.wakeAck) {
        floor.wake(this.wakeAck)
      }
      this.sessions.set(sid, (e = { turns, floor }))
    }
    return e
  }

  observe(seq: number, line: string): void {
    this.currentSeq = seq
    const update = acpSessionUpdateFields(line)
    if (update?.sessionId) {
      this.entry(update.sessionId).floor.observe(seq, line)
      return
    }
    const id = jsonRpcAnswerId(line)
    const sid = typeof id === 'number' ? this.promptToSession.get(id) : undefined
    if (sid) {
      this.sessions.get(sid)?.floor.observe(seq, line)
    }
  }

  floor(through?: number): number | null {
    const seqs = [this.earliestUnrouted(), ...[...this.sessions.values()].map((e) => e.floor.floor(through))]
      .filter((seq): seq is number => seq !== null)
    return seqs.length > 0 ? Math.min(...seqs) : null
  }

  released = (seq: number): void => void this.sessions.forEach(({ floor }) => floor.released(seq))
  tookCut = (): boolean => [...this.sessions.values()].some(({ floor }) => floor.tookCut())
  cutKeys = (through?: number): string[] => [...this.sessions.values()].flatMap(({ floor }) => floor.cutKeys(through))
  wake = (ack: () => void): void => void ((this.wakeAck = ack), this.sessions.forEach(({ floor }) => floor.wake(ack)))
  wakeNow = (): void => void this.wakeAck?.()
  agentTurnEnded = (sid: string): void => void this.sessions.get(sid)?.turns.agentTurnEnded()

  readonly inheritCuts = (
    cuts: readonly AcpInheritedCut[],
    overflow: boolean,
    savedThrough: number,
    openChildren?: readonly string[]
  ): void => {
    const bySession = new Map<string, AcpInheritedCut[]>()
    cuts.forEach((c) => bySession.set(c.session, [...(bySession.get(c.session) ?? []), c]))
    bySession.forEach((g, sid) => this.entry(sid).turns.inheritCuts(g, overflow, savedThrough, openChildren))
  }

  trackPrompt<T>(sid: string, send: (onId: (id: number) => void) => Promise<T>, adopted: boolean): Promise<T> {
    let promptId: number | null = null
    return this.entry(sid)
      .turns.track((onId) => send((id) => ((promptId = id), this.promptToSession.set(id, sid), onId(id))), adopted)
      .finally(() => promptId !== null && this.promptToSession.delete(promptId))
  }

  observeSessionUpdate(params: unknown): void {
    const sid = isRecord(params) && typeof params.sessionId === 'string' ? params.sessionId : null
    if (sid) {
      this.sessions.get(sid)?.turns.observeSessionUpdate(params)
    }
  }

  dropSession(sid: string): void {
    this.sessions.delete(sid)
    for (const [id, owner] of this.promptToSession) {
      if (owner === sid) {
        this.promptToSession.delete(id)
      }
    }
    this.wakeAck?.()
  }
}
