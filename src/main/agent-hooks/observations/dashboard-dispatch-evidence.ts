import { parseHookPayloadForPrefetch } from '#shared/agent-hook-listener/hook-envelope'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  findOrcaDispatchPreambleStart,
  getOrcaDispatchBriefPointerDispatchId
} from '#shared/orchestration/workers/orca-dispatch-status-prompt'
import type { AgentStatusObservation } from '#shared/agent-status/contracts/agent-status-observation'

// Symbols survive in-process row copies but never go on the wire.
const launch = Symbol('dashboardDispatch')
const observations = new WeakMap<AgentStatusObservation, string>()
export function localDispatchPrompt(body: unknown): string | undefined {
  if (!isPlainRecord(body)) {
    return
  }
  const payload =
    typeof body.payload === 'string'
      ? parseHookPayloadForPrefetch(body, body.payload)
      : body.payload
  if (!isPlainRecord(payload) || typeof payload.prompt !== 'string') {
    return
  }
  const raw = payload.prompt
  const pointer = getOrcaDispatchBriefPointerDispatchId(raw)
  if (pointer) {
    return pointer
  }
  const start = findOrcaDispatchPreambleStart(raw)
  if (start < 0) {
    return
  }
  const header = raw.slice(start, start + 24576).split('=== TASK ===', 1)[0]
  if (
    !header.startsWith(
      'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.'
    )
  ) {
    return
  }
  const task = /^Your task ID is: (\S+)$/m.exec(header)?.[1]
  const commands = [
    ...header.matchAll(
      /^ +orca(?:-dev|-ide)? orchestration send --from \S+ --type (escalation|worker_done) .* --task-id (\S+) --dispatch-id (ctx_[A-Za-z0-9_-]+)(?: |$)/gm
    )
  ]
  if (
    commands.length === 2 &&
    commands[0][1] === 'escalation' &&
    commands[1][1] === 'worker_done' &&
    commands.every((c) => c[2] === task && c[3] === commands[0][3])
  ) {
    return commands[0][3]
  }
  return undefined
}
export function markLocalDispatch(event: object, id: string) {
  Object.assign(event, { [launch]: id })
}
export function rememberDispatchObservation(event: object, observation: AgentStatusObservation) {
  if (
    observation.kind === 'transition' &&
    observation.boundary &&
    observation.origin === 'hook' &&
    launch in event &&
    typeof event[launch] === 'string'
  ) {
    observations.set(observation, event[launch])
  }
  return observation
}
export function dashboardDispatchEvidence(observation?: AgentStatusObservation) {
  const dashboardDispatchId = observation && observations.get(observation)
  return dashboardDispatchId ? { dashboardDispatchId } : {}
}
