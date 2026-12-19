// Fleet rules start their bot automations here, on the coordinator, as the fleet reports each sighting.
import {
  fleetRuleMatches,
  isFleetTrigger,
  type AutomationFleetTrigger,
  type FleetTriggerFact
} from '../../../shared/automation-fleet-triggers'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import { isAutomationFleetSessionId } from './automation-fleet-caller'
import { onFleetTriggerSighting, type FleetTriggerSighting } from './fleet-trigger-bus'

export type FleetTriggerRunDeps = {
  automations: () => readonly Automation[]
  runForEvent: (automationId: string, event: AutomationRunEvent) => Promise<unknown>
}

function listening(
  automation: Automation,
  event: FleetTriggerSighting['event']
): AutomationFleetTrigger[] {
  if (!automation.enabled || !automation.bot) {
    return []
  }
  return (automation.on ?? []).filter(
    (rule): rule is AutomationFleetTrigger => isFleetTrigger(rule) && rule.event === event
  )
}

/** An automation's fleet run (any automation's): it never starts automations, so two can't loop. */
function automationRun(fact: FleetTriggerFact): boolean {
  return fact.creatorSessionId !== undefined && isAutomationFleetSessionId(fact.creatorSessionId)
}

function runEvent(rule: AutomationFleetTrigger, fact: FleetTriggerFact): AutomationRunEvent {
  const place = fact.host ?? (fact.pool ? `pool ${fact.pool}` : undefined)
  return {
    triggerId: rule.id,
    source: 'fleet',
    event: fact.event,
    key: fact.key,
    subject: fact.subject,
    occurredAt: fact.occurredAt,
    ...(place ? { place } : {}),
    text: fact.text
  }
}

/** Starts each enabled bot automation one of whose fleet rules matches the sighting. */
export function runFleetSighting(deps: FleetTriggerRunDeps, sighting: FleetTriggerSighting): void {
  const targets = deps
    .automations()
    .map((automation) => ({ automation, rules: listening(automation, sighting.event) }))
    .filter(({ rules }) => rules.length > 0)
  if (targets.length === 0) {
    return
  }
  const fact = sighting.read()
  if (!fact || automationRun(fact)) {
    return
  }
  for (const { automation, rules } of targets) {
    const rule = rules.find((entry) => fleetRuleMatches(entry, fact))
    if (!rule) {
      continue
    }
    void deps.runForEvent(automation.id, runEvent(rule, fact)).catch((error: unknown) => {
      console.warn('[fleet] an automation could not start on a fleet event', automation.id, error)
    })
  }
}

export function bindFleetTriggersToAutomations(deps: FleetTriggerRunDeps): () => void {
  return onFleetTriggerSighting((sighting) => {
    try {
      runFleetSighting(deps, sighting)
    } catch (error) {
      console.warn('[fleet] fleet triggers could not be read', sighting.event, error)
    }
  })
}
