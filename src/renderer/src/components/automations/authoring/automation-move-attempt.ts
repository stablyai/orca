import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import { automationCanonicalLaunchSetup } from '#shared/automations/launch/automation-canonical-launch-setup'
import {
  applyAutomationLaunchSetupPatch,
  hasModernAutomationLaunchSetup
} from '#shared/automations/launch/automation-launch-setup'
import { structuralValuesEqualIgnoringUndefined } from '#shared/collections/structural-value-equality'

export type AutomationMoveInput = Omit<AutomationCreateInput, 'creationKey'>

export type AutomationMoveAttempt = {
  creationKey: string
  /** What the destination was last confirmed to hold. */
  input: AutomationMoveInput
  /** Fields that may differ there, including writes whose reply was lost. */
  unconfirmed: Set<keyof AutomationMoveInput>
}

// The destination derives a group's fields from each other, so one changed field resends them all.
const TARGET_FIELDS = [
  'projectId',
  'runContext',
  'workspaceMode',
  'workspaceId',
  'baseBranch',
  'setupDecision',
  'setupTrustHash',
  'reuseSession'
] as const
const LAUNCH_FIELDS = ['agentId', 'launchSetupPatch', 'extraAgentArgs'] as const
const TIMEZONE_FIELDS = ['timezone', 'timezoneExplicit'] as const

export function trackAutomationMoveRevision(
  attempt: AutomationMoveAttempt,
  definition: AutomationMoveInput
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: All keys come from the two definitions.
  const keys = Object.keys({ ...attempt.input, ...definition }) as (keyof AutomationMoveInput)[]
  for (const key of keys) {
    if (!structuralValuesEqualIgnoringUndefined(attempt.input[key], definition[key])) {
      attempt.unconfirmed.add(key)
    }
  }
  for (const group of [TARGET_FIELDS, LAUNCH_FIELDS, TIMEZONE_FIELDS]) {
    if (group.some((key) => attempt.unconfirmed.has(key))) {
      group.forEach((key) => attempt.unconfirmed.add(key))
    }
  }
}

/** The update that makes `copy` equal `definition`; updates ignore undefined, so clears are explicit. */
export function automationMoveRevision(
  { unconfirmed }: AutomationMoveAttempt,
  definition: AutomationMoveInput,
  copy: Automation
): AutomationUpdateInput {
  const updates: AutomationUpdateInput = Object.fromEntries(
    [...unconfirmed].map((key) => [key, definition[key]])
  )
  if (unconfirmed.has('setupDecision')) {
    updates.setupDecision = definition.setupDecision ?? (copy.setupDecision ? 'skip' : undefined)
  }
  if (unconfirmed.has('launchSetupPatch')) {
    const setup = automationCanonicalLaunchSetup(applyAutomationLaunchSetupPatch(definition))
    delete updates.extraAgentArgs
    // Older hosts refuse `copy`, and without modern settings the legacy patch replaces everything.
    updates.launchSetupPatch =
      hasModernAutomationLaunchSetup(setup) ||
      hasModernAutomationLaunchSetup(automationCanonicalLaunchSetup(copy))
        ? { copy: setup }
        : {
            surface: setup.surface,
            arguments: { kind: 'legacy-extras', value: setup.extraAgentArgs ?? '' }
          }
  }
  return updates
}
