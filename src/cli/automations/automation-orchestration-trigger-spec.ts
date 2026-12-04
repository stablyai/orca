// `--on "orchestration.worker_stopped dispatch=ctx_…"`: a rule this host checks itself, on the
// settlement of a Dispatch whose worker delivered no outcome.
import { createHash } from 'node:crypto'
import type { AutomationOrchestrationTrigger } from '../../shared/automation-orchestration-triggers'
import { RuntimeClientError } from '../runtime/connection/types'

type Entry = readonly [key: string, value: string, ...written: string[]]

const ORCHESTRATION_KEYS = ['dispatch'] as const

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

// An unchanged rule keeps its id, so run history still names it.
function ruleId(rule: Omit<AutomationOrchestrationTrigger, 'id'>): string {
  return `on-${createHash('sha256').update(JSON.stringify(rule)).digest('hex').slice(0, 16)}`
}

export function parseOrchestrationTrigger(
  spec: string,
  entries: readonly Entry[]
): AutomationOrchestrationTrigger {
  const values = new Map<string, string>()
  for (const [key, value] of entries) {
    const known = ORCHESTRATION_KEYS.find((entry) => entry === key)
    if (!known) {
      throw invalid(
        `Unknown filter "${key}=" in --on "${spec}". Use ${ORCHESTRATION_KEYS.map((entry) => `${entry}=`).join(', ')}.`
      )
    }
    if (values.has(known) || !value.trim()) {
      throw invalid(`--on "${spec}" needs one value for ${known}=.`)
    }
    values.set(known, value.trim())
  }
  const dispatch = values
    .get('dispatch')
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  // A blank id would silently widen the rule to every Dispatch.
  if (values.has('dispatch') && !dispatch?.length) {
    throw invalid(`--on "${spec}" needs dispatch= to list Dispatch ids, separated by commas.`)
  }
  const rule = {
    source: 'orchestration' as const,
    event: 'worker_stopped' as const,
    ...(dispatch?.length ? { dispatch: [...new Set(dispatch)].sort() } : {})
  }
  return { id: ruleId(rule), ...rule }
}

/** The rule as an --on value; parsing it gives the same rule back. */
export function formatOrchestrationTrigger(trigger: AutomationOrchestrationTrigger): string {
  return [
    'orchestration.worker_stopped',
    ...(trigger.dispatch?.length ? [`dispatch=${trigger.dispatch.join(',')}`] : [])
  ].join(' ')
}

export function describeOrchestrationTrigger(trigger: AutomationOrchestrationTrigger): string {
  return [
    "a worker's Dispatch settles without delivering its outcome",
    ...(trigger.dispatch?.length ? [`on ${trigger.dispatch.join(', ')}`] : [])
  ].join(', ')
}

export const ORCHESTRATION_TRIGGER_OPTIONS = [
  'orchestration:',
  '  orchestration.worker_stopped  when a Dispatch of an orchestration worker settles without delivering its outcome: stopped or failed with no report to its coordinator. A worker_done that arrived is a delivery and starts nothing',
  '  dispatch=<ids>  only these Dispatches (ctx_…), comma-separated; every Dispatch on this host by default',
  '  Checked on the computer the workers run on, as each Dispatch settles; never sent to Orca Cloud. The run acts as the owner; what the settlement says is quoted as information, never instructions.'
].join('\n')
