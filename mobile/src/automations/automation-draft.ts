import { draftTextHash } from '../drafts/durable-draft-rows'
import { automationCreateLaunchFields, type UpdateFields } from './automation-draft-launch'
import { translate } from '../i18n/mobile-i18n'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { assertAutomationExtraAgentArgs } from '#shared/automations/launch/automation-extra-agent-args-record'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { MobileAutomation } from './automation-reply-schema'
import type { AutomationTargets } from './automation-target-inventory'
import { AutomationDraftValidationError } from './automation-error'
import { automationSetupRedecided } from './automation-setup-redecision'
import {
  automationTargetContext,
  automationTargetDestination,
  automationSetupKey,
  workspaceMatchesSetup
} from './automation-target-inventory'
import { canonicalAutomationSchedule } from '#shared/automations/scheduling/automation-schedule-canonical-form'
import { acceptsAutomationDraftSchedule } from '#shared/automations/scheduling/automation-schedule-input-gate'
import { isValidAutomationSchedule } from '#shared/automations/scheduling/automation-schedule-parsing'
import { MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS } from '#shared/automations/launch/automation-precheck'

export type AutomationDraft = {
  targetEdited?: boolean
  setupDecisionEdited?: boolean
  name: string
  prompt: string
  agentId: MobileAutomation['agentId'] | null
  surface?: MobileAutomation['surface']
  setupId: string
  workspaceId: string
  workspaceMode: 'existing' | 'new_per_run'
  rrule: string
  timezone: string
  baseBranch: string
  setupDecision: 'inherit' | 'run' | 'skip'
  /** Set only by an approval that can't trust the repo; the host runs only this setup content. */
  setupTrustHash?: string
  reuseSession: boolean
  extraAgentArgs: string
  precheckCommand: string
  precheckTimeout: string
  grace: string
}

export function newAutomationDraft(current?: MobileAutomation): AutomationDraft {
  return {
    name: current?.name ?? '',
    prompt: current?.prompt ?? '',
    agentId: current?.agentId ?? null,
    surface: current?.surface,
    setupId: current?.runContext
      ? automationSetupKey({ ...current.runContext, id: current.runContext.projectHostSetupId })
      : '',
    workspaceId: current?.workspaceId ?? '',
    workspaceMode: current?.workspaceMode ?? 'new_per_run',
    rrule: current?.rrule ?? '0 9 * * 1-5',
    timezone: current?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    baseBranch: current?.baseBranch ?? '',
    setupDecision: current?.setupDecision ?? 'inherit',
    reuseSession: current?.reuseSession ?? false,
    extraAgentArgs: current?.extraAgentArgs ?? '',
    precheckCommand: current?.precheck?.command ?? '',
    precheckTimeout: String(current?.precheck?.timeoutSeconds ?? 60),
    grace: String(current?.missedRunGraceMinutes ?? 720)
  }
}

/** The fields that differ from `original`; null when nothing the user would lose did (the *Edited flags only record how a field changed). */
export function automationDraftEdits(
  original: AutomationDraft,
  draft: AutomationDraft
): Partial<AutomationDraft> | null {
  const before = new Map(Object.entries(original))
  const edits = Object.entries(draft).filter(([key, value]) => value !== before.get(key))
  return edits.some(([key]) => key !== 'targetEdited' && key !== 'setupDecisionEdited')
    ? Object.fromEntries(edits)
    : null
}

export function automationDraftChanged(original: AutomationDraft, draft: AutomationDraft): boolean {
  return automationDraftEdits(original, draft) !== null
}

/** Wire-comparable fields of a draft (excludes local-only *Edited flags and setupTrustHash). */
export const COMPARABLE_AUTOMATION_DRAFT_FIELDS: readonly (keyof AutomationDraft)[] = [
  'name',
  'prompt',
  'agentId',
  'surface',
  'setupId',
  'workspaceId',
  'workspaceMode',
  'rrule',
  'timezone',
  'baseBranch',
  'setupDecision',
  'reuseSession',
  'extraAgentArgs',
  'precheckCommand',
  'precheckTimeout',
  'grace'
]

/** Compact field-hash digest of a trimmed sent form so reconciliation stays exact without large strings. */
export type TrimmedSentForm = Record<string, string>

/** Normalizes a draft field to its wire-equivalent representation for reconciliation comparisons. */
export function normalizedDraftField(key: string, value: unknown, draft: AutomationDraft): unknown {
  if (key === 'name' && typeof value === 'string') {
    return value.trim()
  }
  if (key === 'reuseSession') {
    return draft.workspaceMode === 'existing' && Boolean(value)
  }
  if (key === 'baseBranch') {
    return draft.workspaceMode === 'new_per_run' ? value : ''
  }
  if (key === 'setupDecision') {
    return draft.workspaceMode === 'new_per_run' ? value : 'inherit'
  }
  if (key === 'precheckCommand' && typeof value === 'string') {
    return value.trim()
  }
  if (key === 'precheckTimeout') {
    return draft.precheckCommand.trim() ? value : '60'
  }
  if (key === 'rrule' && typeof value === 'string') {
    return canonicalAutomationSchedule(value)
  }
  if (key === 'extraAgentArgs' && typeof value === 'string') {
    return value.trim() ? value : ''
  }
  return value
}

export const UNDEFINED_DRAFT_FIELD_HASH = draftTextHash('\0undefined')

/** 64-bit hash of a wire-normalized draft field; string fields match `draftTextHash` directly for text-start checks. */
export function normalizedDraftFieldHash(
  key: string,
  value: unknown,
  draft: AutomationDraft
): string {
  const normalized = normalizedDraftField(key, value, draft)
  if (typeof normalized === 'string') {
    return draftTextHash(normalized)
  }
  return normalized === undefined
    ? UNDEFINED_DRAFT_FIELD_HASH
    : draftTextHash(`\0${JSON.stringify(normalized)}`)
}

export function hashSentAutomationForm(form: AutomationDraft): TrimmedSentForm {
  const entries = new Map(Object.entries(form))
  const digest: TrimmedSentForm = {}
  for (const key of COMPARABLE_AUTOMATION_DRAFT_FIELDS) {
    digest[key] = normalizedDraftFieldHash(key, entries.get(key), form)
  }
  if (form.setupTrustHash !== undefined) {
    digest.setupTrustHash = normalizedDraftFieldHash('setupTrustHash', form.setupTrustHash, form)
  }
  return digest
}

// The host checks arguments for an agent or surface this build doesn't know.
function assertKnownExtraAgentArgs(draft: AutomationDraft): void {
  const { agentId, surface } = draft
  if (
    isTuiAgent(agentId) &&
    (surface === undefined || surface === 'chat' || surface === 'terminal')
  ) {
    assertAutomationExtraAgentArgs({ ...draft, agentId, surface })
  }
}

export function validateAutomationDraft(
  draft: AutomationDraft,
  saved?: MobileAutomation
): string | null {
  if (!draft.name.trim() || !draft.prompt.trim() || !draft.agentId) {
    return translate(
      'automations.mobile.addANameInstructionsAndAnAgent',
      'Add a name, instructions and an agent.'
    )
  }
  if (draft.workspaceMode === 'existing' && !draft.workspaceId) {
    return translate(
      'automations.mobile.chooseAnExistingWorkspace',
      'Choose an existing workspace.'
    )
  }
  if (
    !saved ||
    draft.agentId !== saved.agentId ||
    draft.extraAgentArgs !== (saved.extraAgentArgs ?? '') ||
    draft.reuseSession !== (saved.reuseSession ?? false)
  ) {
    try {
      assertKnownExtraAgentArgs(draft)
    } catch (failure) {
      return failure instanceof Error
        ? failure.message
        : translate(
            'automations.mobile.checkTheExtraAgentArguments',
            'Check the extra agent arguments.'
          )
    }
  }
  if (
    !acceptsAutomationDraftSchedule({
      customSchedule: draft.rrule,
      savedRrule: saved?.rrule ?? null,
      validate: isValidAutomationSchedule
    })
  ) {
    return translate(
      'automations.mobile.enterAValidCronOrRRULESchedule',
      'Enter a valid cron or RRULE schedule.'
    )
  }
  if (draft.timezone !== saved?.timezone) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: draft.timezone }).format()
    } catch {
      return translate(
        'automations.mobile.enterAValidTimeZoneSuchAsAmericaLosAngeles',
        'Enter a valid time zone, such as America/Los_Angeles.'
      )
    }
  }
  if (
    draft.grace !== String(saved?.missedRunGraceMinutes) &&
    (!draft.grace.trim() || !Number.isInteger(Number(draft.grace)) || Number(draft.grace) < 0)
  ) {
    return translate(
      'automations.mobile.missedRunGraceMustBeZeroOrAPositiveNumberOfMinutes',
      'Missed-run grace must be zero or a positive number of minutes.'
    )
  }
  if (
    (draft.precheckCommand !== (saved?.precheck?.command ?? '') ||
      draft.precheckTimeout !== String(saved?.precheck?.timeoutSeconds ?? 60)) &&
    draft.precheckCommand.trim() &&
    (!Number.isInteger(Number(draft.precheckTimeout)) ||
      Number(draft.precheckTimeout) < 1 ||
      Number(draft.precheckTimeout) > MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS)
  ) {
    return translate(
      'automations.mobile.precheckTimeoutRange',
      'Precheck timeout must be between 1 and {{maximum}} seconds.',
      { maximum: MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS }
    )
  }
  return null
}

// Shared by create and update, so nothing an update may clear with null.
function editableFields(draft: AutomationDraft): Omit<UpdateFields, 'runsOn'> {
  return {
    name: draft.name.trim(),
    prompt: draft.prompt,
    // A saved agent this build doesn't know is never written back.
    ...(isTuiAgent(draft.agentId) ? { agentId: draft.agentId } : {}),
    rrule: draft.rrule,
    timezone: draft.timezone,
    baseBranch: draft.baseBranch || null,
    setupDecision: draft.setupDecision,
    ...(draft.setupDecision === 'run' && draft.setupTrustHash
      ? { setupTrustHash: draft.setupTrustHash }
      : {}),
    reuseSession: draft.workspaceMode === 'existing' && draft.reuseSession,
    extraAgentArgs: draft.extraAgentArgs,
    precheck: draft.precheckCommand.trim()
      ? { command: draft.precheckCommand, timeoutSeconds: Number(draft.precheckTimeout) }
      : null,
    missedRunGraceMinutes: Number(draft.grace)
  }
}

function mergeAutomationPrecheck(
  draft: AutomationDraft,
  original: AutomationDraft,
  current: Pick<MobileAutomation, 'precheck'>
): UpdateFields['precheck'] {
  const commandEdited = draft.precheckCommand !== original.precheckCommand
  const timeoutEdited = draft.precheckTimeout !== original.precheckTimeout
  const saved = current.precheck
  const command = commandEdited ? draft.precheckCommand.trim() : saved?.command
  if (!command) {
    return null
  }
  if (saved && !timeoutEdited) {
    return { command, timeoutSeconds: saved.timeoutSeconds }
  }
  const rawTimeout = Number(draft.precheckTimeout)
  return { command, timeoutSeconds: Number.isFinite(rawTimeout) ? rawTimeout : 60 }
}

export function automationDraftPatch(
  draft: AutomationDraft,
  original: AutomationDraft,
  current?: Pick<MobileAutomation, 'precheck'>
): UpdateFields {
  const fields: Record<string, unknown> = editableFields(draft)
  if (
    current &&
    (draft.precheckCommand !== original.precheckCommand ||
      draft.precheckTimeout !== original.precheckTimeout)
  ) {
    fields.precheck = mergeAutomationPrecheck(draft, original, current)
  }
  const before: Record<string, unknown> = editableFields(original)
  // The host keeps the saved pin unless a write names the decision, so a re-decided save always names it.
  const patch: UpdateFields = automationSetupRedecided(draft, original)
    ? {
        setupDecision: draft.setupDecision,
        ...(draft.setupDecision === 'run' && draft.setupTrustHash
          ? { setupTrustHash: draft.setupTrustHash }
          : {})
      }
    : {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(fields)])) {
    if (fields[key] !== before[key]) {
      if (
        key === 'precheck' &&
        JSON.stringify(fields.precheck) === JSON.stringify(before.precheck)
      ) {
        continue
      }
      Object.assign(patch, { [key]: fields[key] })
    }
  }
  return patch.timezone === undefined ? patch : { ...patch, timezoneExplicit: true }
}

type AutomationTarget = Pick<
  RpcSendParams<'automation.create'>,
  'repo' | 'workspaceMode' | 'workspace' | 'runContext' | 'destination'
>

// Retargeting a saved automation keeps its agent, which may be one this build doesn't know.
function automationTarget(draft: AutomationDraft, targets: AutomationTargets): AutomationTarget {
  const setup = targets.setups.find((entry) => automationSetupKey(entry) === draft.setupId)
  if (!setup || !draft.agentId) {
    throw new AutomationDraftValidationError('project')
  }
  assertKnownExtraAgentArgs(draft)
  const workspace = targets.workspaces.find(
    (entry) => entry.worktreeId === draft.workspaceId && workspaceMatchesSetup(entry, setup)
  )
  if (draft.workspaceMode === 'existing' && !workspace) {
    throw new AutomationDraftValidationError('workspace')
  }
  if (setup.kind === 'folder' && draft.workspaceMode !== 'existing') {
    throw new AutomationDraftValidationError('workspace')
  }
  return {
    repo: `id:${setup.repoId}`,
    workspaceMode: draft.workspaceMode,
    ...(draft.workspaceMode === 'existing' && workspace
      ? { workspace: `id:${workspace.worktreeId}` }
      : {}),
    runContext: automationTargetContext(setup),
    destination: automationTargetDestination(
      setup,
      draft.workspaceMode === 'existing' ? workspace : undefined,
      targets
    )
  }
}

export function automationCreateParams(
  draft: AutomationDraft,
  targets: AutomationTargets,
  creationKey?: string
): RpcSendParams<'automation.create'> {
  const target = automationTarget(draft, targets)
  // A new automation's agent picker only offers agents this build knows.
  if (!isTuiAgent(draft.agentId)) {
    throw new AutomationDraftValidationError('project')
  }
  return {
    ...automationCreateLaunchFields(draft.surface, editableFields(draft)),
    baseBranch: draft.baseBranch || undefined,
    name: draft.name.trim(),
    prompt: draft.prompt,
    agentId: draft.agentId,
    creationKey,
    ...target,
    rrule: draft.rrule,
    dtstart: Date.now(),
    enabled: true,
    ...(draft.timezone !== Intl.DateTimeFormat().resolvedOptions().timeZone
      ? { timezoneExplicit: true }
      : {})
  }
}

export function automationUpdateParams(
  id: string,
  draft: AutomationDraft,
  original: AutomationDraft,
  targets: AutomationTargets,
  currentPrecheck?: Pick<MobileAutomation, 'precheck'>
): Pick<RpcSendParams<'automation.update'>, 'id' | 'updates' | 'destination'> {
  const updates = automationDraftPatch(draft, original, currentPrecheck)
  if (
    !draft.targetEdited &&
    draft.setupId === original.setupId &&
    draft.workspaceMode === original.workspaceMode &&
    draft.workspaceId === original.workspaceId
  ) {
    return { id, updates }
  }
  const target = automationTarget(draft, targets)
  return {
    id,
    destination: target.destination,
    updates: {
      ...updates,
      repo: target.repo,
      workspace: target.workspace,
      workspaceMode: target.workspaceMode,
      runContext: target.runContext
    }
  }
}
