import type { Automation } from '#shared/automations/automation-definition'
import { automationCanonicalLaunchSetup } from '#shared/automations/launch/automation-canonical-launch-setup'
import { automationWithLaunchSetup } from '#shared/automations/launch/automation-launch-setup'
import type { AutomationLaunchSetup } from '#shared/automations/launch/automation-launch-types'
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
import {
  copyHoldsSentDefinition,
  copyHoldsSentRevision,
  type AutomationMoveAttempt,
  type AutomationMoveSnapshot
} from './automation-move-attempt'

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
const LAUNCH_FIELDS: readonly (keyof Automation)[] = [
  'agentId',
  'surface',
  'launchSetup',
  'launchPreferences',
  'agentArgs',
  'extraAgentArgs'
]
const LAUNCH_DRAFT_FIELDS = ['agentId', 'surface', 'extraAgentArgs', 'launchSetupPatch'] as const
// Fields that only make sense together are taken from one side together.
const FIELD_GROUPS: readonly (readonly (keyof Automation)[])[] = [
  TARGET_FIELDS,
  LAUNCH_FIELDS,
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

function permissionFields({ agentArgs, launchPreferences }: AutomationLaunchSetup) {
  return { agentArgs, permissionMode: launchPreferences?.permissionMode }
}

function withKeptLaunchSetup(base: Automation, source: Automation, copy: Automation): Automation {
  if (base.agentId !== copy.agentId || base.agentId !== source.agentId) {
    return base
  }
  const [latest, before, kept] = [base, source, copy].map(automationCanonicalLaunchSetup)
  // A flag in the arguments overrides the saved permission, so a copy that changed either keeps both.
  const now = structuralValuesEqualIgnoringUndefined(
    permissionFields(before),
    permissionFields(kept)
  )
    ? latest
    : {
        ...latest,
        agentArgs: before.agentArgs,
        launchPreferences: {
          ...latest.launchPreferences,
          permissionMode: before.launchPreferences?.permissionMode
        }
      }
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
  const { confirmed, creationKey } = attempt
  const automations = await listAutomationsForTarget(getAutomationAuthorityTarget(target.authority))
  // A copy whose create reply was lost is known only by its key.
  const latest = automations.find((entry) =>
    confirmed ? entry.id === confirmed.copy.id : entry.creationKey === creationKey
  )
  if (!latest) {
    // With no copy left, the next one can only come from what this form saves.
    attempt.source = edit.automation
    attempt.confirmed = attempt.resumedFrom = null
  } else if (
    attempt.draftAtOpen !== edit.draftAtOpen ||
    // Once this form's own try is confirmed, its edits must still apply to what it started from.
    (confirmed && attempt.resumedFrom === confirmed)
  ) {
    // Our own lost writes are undone to the confirmed copy; anything else on the copy was changed there and stays.
    attempt.confirmed = attempt.resumedFrom = confirmed
      ? {
          source: confirmed.source,
          copy: withFieldsFrom(latest, confirmed.copy, (group) =>
            copyHoldsSentRevision(attempt, latest, group)
          )
        }
      : { source: attempt.source, copy: latest }
  } else {
    // This form's own writes give way to what it started from; anything else on the copy was changed there and stays.
    const { source, copy } = attempt.resumedFrom ?? {
      source: attempt.source,
      copy: attempt.source
    }
    attempt.resumedFrom = {
      source,
      copy: withFieldsFrom(latest, copy, (group) => copyHoldsSentDefinition(attempt, latest, group))
    }
  }
  attempt.draftAtOpen = edit.draftAtOpen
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
  // Launch edits only fit the agent the form showed.
  const keepsAgent = copy.agentId === draftAtOpen.agentId || !LAUNCH_DRAFT_FIELDS.some(edited)
  const copyAgentChosen = automation.agentId === source.agentId && copy.agentId !== source.agentId
  const base = withFieldsFrom(
    // Pausing the original to stop double runs must not pause the copy.
    { ...withKeptLaunchSetup(automation, source, copy), enabled: copy.enabled },
    copy,
    (group) =>
      (group !== TARGET_FIELDS || sameProject || !targetChosen) &&
      (group !== LAUNCH_FIELDS || keepsAgent) &&
      ((group === LAUNCH_FIELDS && copyAgentChosen) ||
        group.every((key) => structuralValuesEqualIgnoringUndefined(automation[key], source[key])))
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
