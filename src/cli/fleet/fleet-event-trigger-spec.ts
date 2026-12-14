// `--on "fleet.<event> host=<names> pool=<names>"`: rules the fleet's coordinator checks itself.
import { createHash } from 'node:crypto'
import {
  FLEET_TRIGGER_EVENTS,
  fleetEventTakesHost,
  fleetEventTakesPool,
  type AutomationFleetTrigger,
  type FleetTriggerEvent
} from '../../shared/automation-fleet-triggers'
import { RuntimeClientError } from '../runtime/connection/types'

type Entry = readonly [key: string, value: string, ...written: string[]]

export const FLEET_EVENT_WORDS: Record<FleetTriggerEvent, string> = {
  worker_finished: 'a fleet worker finishes its task',
  worker_failed: 'a fleet worker fails or is stopped',
  worker_stuck: "a fleet worker's host stops answering about it",
  host_offline: 'a fleet host goes offline or away',
  host_back: 'a fleet host comes back online',
  pool_full: 'a start waits or is refused because a pool is full',
  pipeline_finished: 'a delivery pipeline (an `orca orchestration run`) finishes'
}

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

export function isFleetHead(head: string): head is `fleet.${FleetTriggerEvent}` {
  return FLEET_TRIGGER_EVENTS.some((event) => head === `fleet.${event}`)
}

function namesOf(spec: string, key: string, raw: string): string[] {
  const names = raw
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  // An empty list would silently widen the rule to every host or pool.
  if (!names.length) {
    throw invalid(`--on "${spec}" needs ${key}= to list names, separated by commas.`)
  }
  return [...new Set(names)].sort()
}

export function parseFleetTrigger(
  spec: string,
  head: `fleet.${FleetTriggerEvent}`,
  entries: readonly Entry[]
): AutomationFleetTrigger {
  const event = FLEET_TRIGGER_EVENTS.find((entry) => head === `fleet.${entry}`)!
  const values = new Map<'host' | 'pool', string[]>()
  for (const [key, value] of entries) {
    if (key !== 'host' && key !== 'pool') {
      throw invalid(`Unknown filter "${key}=" in --on "${spec}". Use host= or pool=.`)
    }
    const takes = key === 'host' ? fleetEventTakesHost(event) : fleetEventTakesPool(event)
    if (!takes) {
      throw invalid(`--on "${spec}": ${head} takes no ${key}=.`)
    }
    if (values.has(key)) {
      throw invalid(`--on "${spec}" needs one value for ${key}=.`)
    }
    values.set(key, namesOf(spec, key, value))
  }
  const hosts = values.get('host')
  const pools = values.get('pool')
  const rule = {
    source: 'fleet' as const,
    event,
    ...(hosts ? { hosts } : {}),
    ...(pools ? { pools } : {})
  }
  // An unchanged rule keeps its id, so run history still names it.
  const id = `on-${createHash('sha256').update(JSON.stringify(rule)).digest('hex').slice(0, 16)}`
  return { id, ...rule }
}

function quoted(names: readonly string[]): string {
  const value = names.join(',')
  return /[\s"\\]/.test(value) ? `"${value.replace(/["\\]/g, '\\$&')}"` : value
}

/** The rule as an --on value; parsing it gives the same rule back. */
export function formatFleetTrigger(trigger: AutomationFleetTrigger): string {
  return [
    `fleet.${trigger.event}`,
    ...(trigger.hosts ? [`host=${quoted(trigger.hosts)}`] : []),
    ...(trigger.pools ? [`pool=${quoted(trigger.pools)}`] : [])
  ].join(' ')
}

export function describeFleetTrigger(trigger: AutomationFleetTrigger): string {
  return [
    FLEET_EVENT_WORDS[trigger.event],
    ...(trigger.hosts ? [`on ${trigger.hosts.join(', ')}`] : []),
    ...(trigger.pools ? [`in pool ${trigger.pools.join(', ')}`] : [])
  ].join(', ')
}

export const FLEET_TRIGGER_OPTIONS = [
  'fleet:',
  ...FLEET_TRIGGER_EVENTS.map((event) => `  fleet.${event}  when ${FLEET_EVENT_WORDS[event]}`),
  '  host=<names>  only on these fleet hosts, by name (local is this computer), comma-separated (worker and host events)',
  '  pool=<names>  only on hosts of these pools, or for these pools, comma-separated (worker, host and pool_full events)',
  "  Checked on the computer that runs the fleet, as it happens; never through Orca Cloud. Workers that automations' own fleet runs start never start one; a run that starts workers itself can start its automation again, so narrow it with host= or pool=."
].join('\n')
