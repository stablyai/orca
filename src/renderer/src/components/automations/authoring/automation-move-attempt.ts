import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import type { AutomationHostTarget } from '../hosts/automation-host-client'
import type { AutomationDraft } from './AutomationEditorDialog'
import { automationCanonicalLaunchSetup } from '#shared/automations/launch/automation-canonical-launch-setup'
import {
  applyAutomationLaunchSetupPatch,
  hasModernAutomationLaunchSetup
} from '#shared/automations/launch/automation-launch-setup'
import { structuralValuesEqualIgnoringUndefined } from '#shared/collections/structural-value-equality'

export type AutomationMoveInput = Omit<AutomationCreateInput, 'creationKey'>

/** The source at the last confirmed try, and its copy as last seen. */
export type AutomationMoveSnapshot = { source: Automation; copy: Automation }

export type AutomationMoveAttempt = {
  creationKey: string
  /** The source that a copy whose create reply was lost came from. */
  source: Automation
  /** The first try's definition, compared against until a copy is confirmed. */
  input: AutomationMoveInput
  /** Fields that may differ there, including writes whose reply was lost. */
  unconfirmed: Set<keyof AutomationMoveInput>
  /** The last confirmed definition and every one sent since; any of them may be what the copy holds. */
  sent: AutomationMoveInput[]
  confirmed: AutomationMoveSnapshot | null
  /** Identifies the form session of the last try. */
  draftAtOpen: AutomationDraft | null
  /** What that session's edits apply to; null when it started from the source alone. */
  resumedFrom: AutomationMoveSnapshot | null
}

/** No pairing revision or row key: either can change between tries and would lose the attempt. */
export function automationMoveKey(
  sourceTarget: AutomationHostTarget,
  sourceId: string,
  destinationKey: string
): string {
  return JSON.stringify([sourceTarget, sourceId, destinationKey])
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

const FIELD_GROUPS: readonly (readonly (keyof AutomationMoveInput)[])[] = [
  TARGET_FIELDS,
  LAUNCH_FIELDS,
  TIMEZONE_FIELDS
]

function fieldGroups(
  keys: readonly (keyof AutomationMoveInput)[]
): readonly (readonly (keyof AutomationMoveInput)[])[] {
  const grouped = FIELD_GROUPS.flat()
  return [...FIELD_GROUPS, ...keys.filter((key) => !grouped.includes(key)).map((key) => [key])]
}

function copyHolds(
  copy: Automation,
  definition: AutomationMoveInput,
  group: readonly (keyof AutomationMoveInput)[]
): boolean {
  // The destination stores its own run context for the project, never the one sent.
  const compared = group.filter((key) => key !== 'runContext')
  return compared.every((key) =>
    key === 'launchSetupPatch' || key === 'extraAgentArgs'
      ? structuralValuesEqualIgnoringUndefined(
          automationCanonicalLaunchSetup(applyAutomationLaunchSetupPatch(definition)),
          automationCanonicalLaunchSetup(copy)
        )
      : structuralValuesEqualIgnoringUndefined(definition[key] ?? null, copy[key] ?? null)
  )
}

export function trackAutomationMoveRevision(
  { input, unconfirmed, confirmed, sent }: AutomationMoveAttempt,
  definition: AutomationMoveInput
): void {
  sent.push(definition)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: All keys come from the two definitions.
  const keys = Object.keys({ ...input, ...definition }) as (keyof AutomationMoveInput)[]
  // Pausing the original to stop double runs must not pause the copy.
  const revisable = keys.filter((key) => key !== 'enabled')
  for (const group of fieldGroups(revisable)) {
    const held = confirmed
      ? copyHolds(confirmed.copy, definition, group)
      : group.every((key) => structuralValuesEqualIgnoringUndefined(input[key], definition[key]))
    if (!held) {
      group.forEach((key) => unconfirmed.add(key))
    }
  }
}

/** False when someone else changed these fields on the copy since. */
export function copyHoldsSentRevision(
  { unconfirmed, sent }: AutomationMoveAttempt,
  copy: Automation,
  fields: readonly string[]
): boolean {
  const keys = [...unconfirmed].filter((key) => fields.includes(key))
  return keys.length > 0 && sent.some((definition) => copyHolds(copy, definition, keys))
}

/** Like copyHoldsSentRevision, for a form whose own tries may have written any field. */
export function copyHoldsSentDefinition(
  { sent }: AutomationMoveAttempt,
  copy: Automation,
  fields: readonly string[]
): boolean {
  return sent.some((definition) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: All keys come from the definition.
    const groups = fieldGroups(Object.keys(definition) as (keyof AutomationMoveInput)[])
    const keys = groups.flat().filter((key) => fields.includes(key))
    return copyHolds(copy, definition, keys)
  })
}

/** Drops fields the replayed create shows the copy already holds. */
export function settleAutomationMoveRevision(
  { unconfirmed }: AutomationMoveAttempt,
  definition: AutomationMoveInput,
  copy: Automation
): void {
  for (const group of fieldGroups([...unconfirmed])) {
    if (copyHolds(copy, definition, group)) {
      group.forEach((key) => unconfirmed.delete(key))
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
