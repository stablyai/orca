// Session state read from a reattached ACP relay's kept lines and outstanding requests.

import type { ProviderRelayKeepSpec } from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { jsonRpcResultOf } from '../../provider-relay/relayed-json-rpc-lines'
import {
  ACP_PROTOCOL_VERSION,
  InitializeResponseSchema,
  type InitializeResponse
} from '../generated/acp-protocol.generated'
import { keptAcpSessionStart, type AcpSessionStarted } from '../protocol/acp-session-setup'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'

const SESSION_STARTS = ['session/new', 'session/load', 'session/resume']
/** Starts that name the session they open; their answer doesn't. */
const SESSION_REOPENS = ['session/load', 'session/resume']
const SET_CONFIG = 'session/set_config_option'
const SET_MODEL = 'session/set_model'
const PROMPT = 'session/prompt'
const STATE_UPDATES = ['config_option_update', 'current_mode_update', 'available_commands_update']

/** Session state the daemon keeps for the next app: the start answer and the latest state updates.
 *  Markers name the update kind as a JSON key and value, so text inside a string never matches. */
const ACP_RELAY_KEEP: ProviderRelayKeepSpec = {
  answers: [...SESSION_STARTS, SET_CONFIG],
  lines: STATE_UPDATES.flatMap((kind) => [
    `"sessionUpdate":"${kind}"`,
    `"sessionUpdate": "${kind}"`
  ]),
  // An unanswered prompt is a running turn; the daemon never idle-stops it.
  outstanding: [PROMPT],
  // Its answer is empty, so the model the user picked is read from the request; a reopen's answer
  // names no session, so the session it opened is read from its request.
  requests: [SET_MODEL, ...SESSION_REOPENS]
}

/** With the dialect's fixed housekeeping replies; never one for a request Orca shows the person. */
export function acpRelayKeep(dialect: AcpLaunchSpec['dialect']): ProviderRelayKeepSpec {
  const replies = Object.entries(dialect.detachedReplies ?? {}).filter(
    ([method]) => dialect.request?.(method, {}) === undefined
  )
  return replies.length > 0
    ? { ...ACP_RELAY_KEEP, replies: Object.fromEntries(replies) }
    : ACP_RELAY_KEEP
}

/** A kept state change, replayed as the `session/update` the agent sent or implied. */
export type AcpKeptUpdate = { sessionId: string | undefined; update: Record<string, unknown> }

/** What a reattached agent already did for the app that started it. */
export type AcpKeptAgent = {
  /** The earlier app's highest request id; this app's ids start above it. */
  requestFloor: number
  initialize: InitializeResponse | null
  /** The latest session start the agent answered; a reopen with the session its request named. */
  sessionStart: { method: string; result: unknown; sessionId?: string } | null
  /** State changes since that start, oldest first. */
  updates: AcpKeptUpdate[]
  /** The earlier app's latest prompt the agent still owes or answers in the replay; null: none. */
  earlierPromptId: number | null
  /** Every prompt the earlier app still owes or answers in the replay, oldest first. */
  earlierPromptIds: readonly number[]
  /** Every line the agent sent for that prompt is in the replay, so its turn reads as live. */
  earlierPromptWhole: boolean
  /** The model picked since that start; null: the start's own. */
  modelId: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A kept line as a state update: a listed `session/update`, or a config write's answer. */
function keptUpdate(name: string, line: string): AcpKeptUpdate | null {
  if (name === `a:${SET_CONFIG}`) {
    const result = jsonRpcResultOf(line)
    return isRecord(result) && Array.isArray(result.configOptions)
      ? {
          sessionId: undefined,
          update: { sessionUpdate: 'config_option_update', configOptions: result.configOptions }
        }
      : null
  }
  let message: unknown
  try {
    message = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(message) || message.method !== 'session/update' || !isRecord(message.params)) {
    return null
  }
  const { sessionId, update } = message.params
  return isRecord(update) &&
    typeof update.sessionUpdate === 'string' &&
    STATE_UPDATES.includes(update.sessionUpdate)
    ? { sessionId: typeof sessionId === 'string' ? sessionId : undefined, update }
    : null
}

/** Read once per attach: the launch and the session both use it. */
const keptAgents = new WeakMap<RelayedProviderChild, AcpKeptAgent>()

export function acpKeptAgent(child: RelayedProviderChild): AcpKeptAgent {
  let kept = keptAgents.get(child)
  if (!kept) {
    kept = readKeptAgent(child)
    keptAgents.set(child, kept)
  }
  return kept
}

function readKeptAgent(child: RelayedProviderChild): AcpKeptAgent {
  const attach = child.attachResult
  let sessionStart: (AcpKeptAgent['sessionStart'] & { seq: number }) | null = null
  const updates: { seq: number; update: AcpKeptUpdate }[] = []
  let model: { seq: number; id: string } | null = null
  const reopens: { seq: number; method: string; sessionId: string | null }[] = []
  for (const { seq, name } of attach?.kept ?? []) {
    const lines = child.kept.at(seq)
    if (lines.length === 0) {
      continue
    }
    if (name === `q:${SET_MODEL}`) {
      const id = keptRequestParam(lines, SET_MODEL, 'modelId')
      model = id === null ? model : { seq, id }
      continue
    }
    const reopen = name.startsWith('q:') ? name.slice(2) : null
    if (reopen && SESSION_REOPENS.includes(reopen)) {
      const params = keptRequestParams(lines, reopen)
      if (params !== undefined) {
        reopens.push({
          seq,
          method: reopen,
          sessionId: typeof params?.sessionId === 'string' ? params.sessionId : null
        })
      }
      continue
    }
    const method = name.startsWith('a:') ? name.slice(2) : null
    if (method && SESSION_STARTS.includes(method)) {
      const result = lines.map(jsonRpcResultOf).find((value) => value !== undefined)
      if (result !== undefined && (!sessionStart || seq > sessionStart.seq)) {
        sessionStart = { method, result, seq }
      }
      continue
    }
    const update = lines.map((line) => keptUpdate(name, line)).find((value) => value !== null)
    if (update) {
      updates.push({ seq, update })
    }
  }
  const startSeq = sessionStart?.seq ?? Number.POSITIVE_INFINITY
  const prompts = (attach?.outstanding ?? []).filter(
    (request): request is typeof request & { id: number } =>
      request.method === PROMPT && typeof request.id === 'number'
  )
  const prompt = prompts.at(-1)
  const initialize = InitializeResponseSchema.safeParse(jsonRpcResultOf(child.initializeLine))
  return {
    requestFloor: attach?.maxClientRequestId ?? 0,
    initialize:
      initialize.success && initialize.data.protocolVersion === ACP_PROTOCOL_VERSION
        ? initialize.data
        : null,
    sessionStart: sessionStart && {
      method: sessionStart.method,
      result: sessionStart.result,
      ...keptReopenSession(sessionStart, reopens)
    },
    // An update naming its session may come while the agent answers the start (Grok's commands);
    // only one that doesn't (a config answer) must follow the start to be its state.
    updates: updates
      .filter((entry) => entry.seq > startSeq || entry.update.sessionId !== undefined)
      .sort((a, b) => a.seq - b.seq)
      .map((entry) => entry.update),
    earlierPromptId: prompt?.id ?? null,
    earlierPromptIds: prompts.map((entry) => entry.id),
    earlierPromptWhole:
      prompts.length > 0 && prompts.every((entry) => entry.replayedWhole === true),
    modelId: model && model.seq > startSeq ? model.id : null
  }
}

/** Params of the kept JSON-RPC request for `method` among lines sharing a seq; undefined if none. */
function keptRequestParams(
  lines: readonly string[],
  method: string
): Record<string, unknown> | null | undefined {
  for (const line of lines) {
    try {
      const message: unknown = JSON.parse(line)
      if (isRecord(message) && message.method === method) {
        return isRecord(message.params) ? message.params : null
      }
    } catch {
      continue
    }
  }
  return undefined
}

function keptRequestParam(lines: readonly string[], method: string, key: string): string | null {
  const params = keptRequestParams(lines, method)
  return params && typeof params[key] === 'string' ? params[key] : null
}

/** The session a kept reopen's request named: kept at `-seq` (or `seq` on an older daemon) of its
 *  answer. None kept (a daemon or build that didn't keep it) leaves the chat's own resume ID. */
function keptReopenSession(
  start: { method: string; seq: number },
  reopens: readonly { seq: number; method: string; sessionId: string | null }[]
): { sessionId?: string } {
  const request = reopens.findLast(
    (entry) => entry.method === start.method && Math.abs(entry.seq) === start.seq
  )
  return request ? { sessionId: request.sessionId ?? '' } : {}
}

/** The kept session, when everything needed to carry on without asking the agent again was kept. */
export function restorableAcpSession(
  kept: AcpKeptAgent,
  sessionId: string | undefined
): AcpSessionStarted | null {
  // One that ended while Orca was closed still opens, so its last output reaches the chat first.
  const { initialize, sessionStart, modelId } = kept
  if (!initialize || !sessionStart) {
    return null
  }
  // The start reports the model it opened with; a later pick is the one the agent runs.
  const result = isRecord(sessionStart.result) ? sessionStart.result : null
  const models = result && isRecord(result.models) ? result.models : null
  return keptAcpSessionStart(
    result && models && modelId !== null
      ? { ...sessionStart, result: { ...result, models: { ...models, currentModelId: modelId } } }
      : sessionStart,
    sessionId
  )
}
