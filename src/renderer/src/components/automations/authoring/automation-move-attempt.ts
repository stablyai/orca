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

/** A source and its copy, less this move's own writes that a later try may still undo. */
export type AutomationMoveSnapshot = { source: Automation; copy: Automation }

export type AutomationMoveAttempt = {
  creationKey: string
  /** The copy as last read or confirmed; null until one is known. */
  seen: Automation | null
  /** Every definition sent since, any of which may have landed without a reply. */
  sent: AutomationMoveInput[]
  /** Identifies the form session of the last try. */
  draftAtOpen: AutomationDraft | null
  /** What that session's edits apply to. */
  openedFrom: AutomationMoveSnapshot
  /** What the next session's edits will apply to; null until a copy is known. */
  confirmed: AutomationMoveSnapshot | null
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

function definitionGroups(
  definition: AutomationMoveInput
): readonly (readonly (keyof AutomationMoveInput)[])[] {
  const grouped = FIELD_GROUPS.flat()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: All keys come from the definition.
  const keys = Object.keys(definition) as (keyof AutomationMoveInput)[]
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

/** False when these fields were changed on the copy itself since it was last seen. */
export function copyHoldsOwnFields(
  { seen, sent }: AutomationMoveAttempt,
  copy: Automation,
  fields: readonly (keyof Automation)[]
): boolean {
  if (seen && fields.every((key) => structuralValuesEqualIgnoringUndefined(copy[key], seen[key]))) {
    return true
  }
  const names: readonly string[] = fields
  return sent.some((definition) => {
    const sentKeys = definitionGroups(definition).flat()
    const keys = sentKeys.filter((key) => names.includes(key))
    return copyHolds(copy, definition, keys)
  })
}

/** What to write to the copy a replayed create returned: only what this try changes. */
export function revisedAutomationMoveFields(
  { seen }: AutomationMoveAttempt,
  definition: AutomationMoveInput,
  copy: Automation
): Set<keyof AutomationMoveInput> {
  const revised = definitionGroups(definition).filter(
    (group) =>
      // Pausing the original to stop double runs must not pause the copy.
      !group.includes('enabled') &&
      // The destination sets this for its own project; a null from here would erase it.
      !group.includes('sourceContext') &&
      !copyHolds(copy, definition, group) &&
      !(seen && copyHolds(seen, definition, group))
  )
  return new Set(revised.flat())
}

/** The update that makes these fields of `copy` equal `definition`; updates ignore undefined, so clears are explicit. */
export function automationMoveRevision(
  fields: ReadonlySet<keyof AutomationMoveInput>,
  definition: AutomationMoveInput,
  copy: Automation
): AutomationUpdateInput {
  const updates: AutomationUpdateInput = Object.fromEntries(
    [...fields].map((key) => [key, definition[key]])
  )
  if (fields.has('setupDecision')) {
    updates.setupDecision = definition.setupDecision ?? (copy.setupDecision ? 'skip' : undefined)
  }
  if (
    fields.has('precheck') &&
    definition.precheck &&
    copy.precheck?.onError &&
    !definition.precheck.onError
  ) {
    updates.precheck = { ...definition.precheck, onError: 'skip' }
  }
  if (fields.has('launchSetupPatch')) {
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
