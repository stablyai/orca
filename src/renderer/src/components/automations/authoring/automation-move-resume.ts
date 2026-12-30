import type { Automation } from '#shared/automations/automation-definition'
import { automationCanonicalLaunchSetup } from '#shared/automations/launch/automation-canonical-launch-setup'
import { automationWithLaunchSetup } from '#shared/automations/launch/automation-launch-setup'
import { AutomationCanonicalLaunchSetup } from '#shared/rpc-contract/automations/automation-params'
import { structuralValuesEqualIgnoringUndefined } from '#shared/collections/structural-value-equality'
import { isRecord } from '#shared/validation/record'
import {
  getAutomationAuthorityTarget,
  listAutomationsForTarget
} from '../hosts/automation-host-client'
import type { AutomationDraft } from './AutomationEditorDialog'
import type { AutomationCreateDestination } from './automation-create-destination'
import { draftEdits } from './automation-draft-model'
import { buildAutomationEditDraft } from './automation-edit-draft'
import type { AutomationMoveAttempt, AutomationMoveSnapshot } from './automation-move-attempt'

type AutomationEdit = {
  automation: Automation
  draft: AutomationDraft
  draftAtOpen: AutomationDraft | null
}

const TARGET_FIELDS: readonly (keyof Automation)[] = [
  'projectId',
  'runContext',
  'workspaceMode',
  'workspaceId',
  'baseBranch',
  'setupDecision',
  'setupTrustHash',
  'reuseSession'
]
// Fields that only make sense together are taken from one side together.
const FIELD_GROUPS: readonly (readonly (keyof Automation)[])[] = [
  TARGET_FIELDS,
  ['agentId', 'surface', 'launchSetup', 'launchPreferences', 'agentArgs', 'extraAgentArgs'],
  ['timezone', 'timezoneExplicit'],
  ['rrule', 'dtstart'],
  ['name'],
  ['prompt'],
  ['precheck'],
  ['missedRunGraceMinutes'],
  ['sourceContext']
]

function withFieldsFrom(
  base: Automation,
  other: Automation,
  takes: (group: readonly (keyof Automation)[]) => boolean
): Automation {
  const taken = FIELD_GROUPS.filter(takes).flat()
  return { ...base, ...Object.fromEntries(taken.map((key) => [key, other[key]])) }
}

/** The copy's value with only what changed on the source since, so a kept permission is never widened. */
function mergeSourceChange(now: unknown, before: unknown, copy: unknown): unknown {
  if (structuralValuesEqualIgnoringUndefined(now, before)) {
    return copy
  }
  if (!isRecord(now)) {
    return now
  }
  const old = isRecord(before) ? before : {}
  const kept = isRecord(copy) ? copy : {}
  return Object.fromEntries(
    Object.keys({ ...now, ...old, ...kept })
      .map((key) => [key, mergeSourceChange(now[key], old[key], kept[key])])
      .filter(([, value]) => value !== undefined)
  )
}

function withKeptLaunchSetup(base: Automation, source: Automation, copy: Automation): Automation {
  if (base.agentId !== copy.agentId || base.agentId !== source.agentId) {
    return base
  }
  const [now, before, kept] = [base, source, copy].map(automationCanonicalLaunchSetup)
  const launchSetup = AutomationCanonicalLaunchSetup.parse(mergeSourceChange(now, before, kept))
  return automationWithLaunchSetup({ ...base, launchSetup })
}

/** Reapplies a new form session's edits to the copy a previous try left, which the source no longer matches. */
export async function resumeAutomationMove(
  attempts: Map<string, AutomationMoveAttempt>,
  moveKey: string,
  target: AutomationCreateDestination,
  edit: AutomationEdit
): Promise<AutomationEdit> {
  const attempt = attempts.get(moveKey)
  if (!attempt || !edit.draftAtOpen) {
    return edit
  }
  if (attempt.draftAtOpen !== edit.draftAtOpen) {
    const { confirmed, creationKey } = attempt
    const automations = await listAutomationsForTarget(
      getAutomationAuthorityTarget(target.authority)
    )
    // A copy whose create reply was lost is known only by its key.
    const latest = automations.find((entry) =>
      confirmed ? entry.id === confirmed.copy.id : entry.creationKey === creationKey
    )
    if (confirmed) {
      const unconfirmed = new Set<string>(attempt.unconfirmed)
      // Later tries compare with the copy this form saw, so reading a value never counts as writing it.
      attempt.confirmed = attempt.resumedFrom = {
        source: confirmed.source,
        // The replayed create restores a copy that is gone, so it needs the last one seen.
        copy: withFieldsFrom(latest ?? confirmed.copy, confirmed.copy, (group) =>
          group.some((key) => unconfirmed.has(key))
        )
      }
    } else if (latest) {
      attempt.confirmed = attempt.resumedFrom = { source: attempt.source, copy: latest }
    } else {
      // No earlier create landed, so a copy can only come from what this form saves.
      attempt.source = edit.automation
    }
    attempt.draftAtOpen = edit.draftAtOpen
  }
  return attempt.resumedFrom
    ? rebaseAutomationEdit(attempt.resumedFrom, edit, edit.draftAtOpen)
    : edit
}

function rebaseAutomationEdit(
  { source, copy }: AutomationMoveSnapshot,
  { automation, draft }: AutomationEdit,
  draftAtOpen: AutomationDraft
): AutomationEdit {
  const { edited, scheduleEdited } = draftEdits(draft, draftAtOpen)
  const copyDraft = buildAutomationEditDraft(copy)
  const sameProject = draft.projectId === copyDraft.projectId
  const targetChosen = edited('projectId') || edited('workspaceMode') || edited('workspaceId')
  const base = withFieldsFrom(
    // Pausing the original to stop double runs must not pause the copy.
    { ...withKeptLaunchSetup(automation, source, copy), enabled: copy.enabled },
    copy,
    (group) =>
      (group !== TARGET_FIELDS || sameProject || !targetChosen) &&
      group.every((key) => structuralValuesEqualIgnoringUndefined(automation[key], source[key]))
  )
  const baseDraft = buildAutomationEditDraft(base)
  // Choosing a project also fills in a workspace, which a new-per-run form never shows.
  const keepsWorkspace =
    !targetChosen ||
    (draft.projectId === baseDraft.projectId &&
      !edited('workspaceMode') &&
      (!edited('workspaceId') || draft.workspaceMode === 'new_per_run'))
  // Choosing a project clears the branch, so an empty one is no choice while the project stays the copy's.
  const branchCleared = edited('projectId') && sameProject && !draft.baseBranch
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: All keys come from the draft.
  const editedKeys = (Object.keys(draft) as (keyof AutomationDraft)[]).filter(
    (key) => edited(key) && !(key === 'baseBranch' && branchCleared)
  )
  const { projectId, workspaceMode, workspaceId } = keepsWorkspace ? baseDraft : draft
  const { preset, time, dayOfWeek, customSchedule } = scheduleEdited ? draft : baseDraft
  return {
    automation: base,
    draft: {
      ...baseDraft,
      ...Object.fromEntries(editedKeys.map((key) => [key, draft[key]])),
      projectId,
      workspaceMode,
      workspaceId,
      preset,
      time,
      dayOfWeek,
      customSchedule
    },
    draftAtOpen: baseDraft
  }
}
