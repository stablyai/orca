import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import { canonicalAutomationSchedule } from '../../../../../shared/automations/scheduling/automation-schedule-canonical-form'
import { normalizeAutomationPrecheck } from '../../../../../shared/automations/launch/automation-precheck'
import { applyAutomationLaunchSetupPatch } from '../../../../../shared/automations/launch/automation-launch-setup'
import { automationCanonicalLaunchSetup } from '../../../../../shared/automations/launch/automation-canonical-launch-setup'
import { storedExtraAgentArgs } from '../../../../../shared/automations/launch/automation-extra-agent-args-record'

function requestedLaunchSetup(requested: AutomationCreateInput) {
  const setup = applyAutomationLaunchSetupPatch(requested)
  return automationCanonicalLaunchSetup({
    ...setup,
    extraAgentArgs: storedExtraAgentArgs(setup.extraAgentArgs)
  })
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
    return false
  }
  const left = Object.entries(a).filter(([, value]) => value !== undefined)
  const right = Object.entries(b).filter(([, value]) => value !== undefined)
  return (
    left.length === right.length &&
    left.every(([key, value]) =>
      right.some(([otherKey, otherValue]) => key === otherKey && sameValue(value, otherValue))
    )
  )
}

function prechecksMatch(a: Automation['precheck'], b: AutomationCreateInput['precheck']): boolean {
  return sameValue(normalizeAutomationPrecheck(a), normalizeAutomationPrecheck(b))
}

export function movedAutomationCopyCarriesRequest(
  copy: Automation,
  requested: AutomationCreateInput
): boolean {
  return (
    copy.name === (requested.name.trim() || 'Untitled automation') &&
    copy.prompt === requested.prompt &&
    prechecksMatch(copy.precheck, requested.precheck) &&
    copy.agentId === requested.agentId &&
    sameValue(automationCanonicalLaunchSetup(copy), requestedLaunchSetup(requested)) &&
    copy.workspaceMode === requested.workspaceMode &&
    copy.workspaceId ===
      (requested.workspaceMode === 'existing' ? (requested.workspaceId ?? null) : null) &&
    copy.baseBranch ===
      (requested.workspaceMode === 'new_per_run' ? (requested.baseBranch ?? null) : null) &&
    (copy.workspaceMode === 'existing' && copy.reuseSession === true) ===
      (requested.workspaceMode === 'existing' && requested.reuseSession === true) &&
    canonicalAutomationSchedule(copy.rrule) === canonicalAutomationSchedule(requested.rrule) &&
    copy.dtstart === requested.dtstart &&
    copy.enabled === (requested.enabled ?? true) &&
    copy.timezone === requested.timezone &&
    (copy.timezoneExplicit === undefined ||
      copy.timezoneExplicit === (requested.timezoneExplicit ?? false)) &&
    (copy.skipScheduleSpread ?? false) === (requested.skipScheduleSpread ?? false)
  )
}

export function movedAutomationCopyRequestUpdates(
  requested: AutomationCreateInput,
  copy: Automation
): AutomationUpdateInput {
  const launchSetup = requestedLaunchSetup(requested)
  return {
    name: requested.name,
    prompt: requested.prompt,
    ...(!prechecksMatch(copy.precheck, requested.precheck)
      ? { precheck: normalizeAutomationPrecheck(requested.precheck) }
      : {}),
    ...(copy.agentId !== requested.agentId ? { agentId: requested.agentId } : {}),
    ...(copy.agentId !== requested.agentId ||
    !sameValue(automationCanonicalLaunchSetup(copy), launchSetup)
      ? { launchSetupPatch: { copy: launchSetup } }
      : {}),
    workspaceMode: requested.workspaceMode,
    workspaceId: requested.workspaceMode === 'existing' ? (requested.workspaceId ?? null) : null,
    baseBranch: requested.workspaceMode === 'new_per_run' ? (requested.baseBranch ?? null) : null,
    reuseSession: requested.workspaceMode === 'existing' && requested.reuseSession === true,
    ...(canonicalAutomationSchedule(copy.rrule) !== canonicalAutomationSchedule(requested.rrule)
      ? { rrule: requested.rrule }
      : {}),
    timezone: requested.timezone,
    timezoneExplicit: requested.timezoneExplicit ?? false,
    ...(copy.dtstart !== requested.dtstart ? { dtstart: requested.dtstart } : {}),
    enabled: requested.enabled ?? true,
    skipScheduleSpread: requested.skipScheduleSpread ?? false
  }
}
