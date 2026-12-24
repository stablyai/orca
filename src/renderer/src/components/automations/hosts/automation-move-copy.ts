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
  const setup = automationCanonicalLaunchSetup(copy)
  const requestedSetup = requestedLaunchSetup(requested)
  if (setup.surface === undefined && requestedSetup.surface === 'terminal') {
    setup.surface = 'terminal'
  }
  return (
    copy.name === (requested.name.trim() || 'Untitled automation') &&
    copy.prompt === requested.prompt &&
    prechecksMatch(copy.precheck, requested.precheck) &&
    copy.agentId === requested.agentId &&
    sameValue(setup, requestedSetup) &&
    copy.workspaceMode === requested.workspaceMode &&
    copy.workspaceId ===
      (requested.workspaceMode === 'existing' ? (requested.workspaceId ?? null) : null) &&
    copy.baseBranch ===
      (requested.workspaceMode === 'new_per_run' ? (requested.baseBranch ?? null) : null) &&
    (copy.workspaceMode === 'existing' && copy.reuseSession === true) ===
      (requested.workspaceMode === 'existing' && requested.reuseSession === true) &&
    canonicalAutomationSchedule(copy.rrule) === canonicalAutomationSchedule(requested.rrule) &&
    copy.dtstart === requested.dtstart &&
    copy.missedRunGraceMinutes === (requested.missedRunGraceMinutes ?? 720) &&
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
  const copySetup = automationCanonicalLaunchSetup(copy)
  return {
    name: requested.name,
    prompt: requested.prompt,
    ...(!prechecksMatch(copy.precheck, requested.precheck)
      ? { precheck: normalizeAutomationPrecheck(requested.precheck) }
      : {}),
    ...(copy.agentId !== requested.agentId ? { agentId: requested.agentId } : {}),
    ...(copy.agentId !== requested.agentId || !sameValue(copySetup, launchSetup)
      ? {
          launchSetupPatch:
            launchSetup.surface !== undefined &&
            launchSetup.launchPreferences === undefined &&
            launchSetup.agentArgs === undefined &&
            copySetup.launchPreferences === undefined &&
            copySetup.agentArgs === undefined
              ? {
                  surface: launchSetup.surface,
                  ...(launchSetup.extraAgentArgs !== undefined ||
                  copySetup.extraAgentArgs !== undefined
                    ? {
                        arguments: {
                          kind: 'legacy-extras' as const,
                          value: launchSetup.extraAgentArgs ?? ''
                        }
                      }
                    : {})
                }
              : { copy: launchSetup }
        }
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
    missedRunGraceMinutes: requested.missedRunGraceMinutes ?? 720,
    enabled: requested.enabled ?? true,
    skipScheduleSpread: requested.skipScheduleSpread ?? false
  }
}
