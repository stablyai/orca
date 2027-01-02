import { toast } from 'sonner'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import type {
  AutomationAuthorityRef,
  StableAutomationCatalogRef
} from '../../../../../shared/automations/ownership/automation-owner-ref'
import type { AutomationDestination } from '../../../../../shared/automations/ownership/automation-owner-precondition'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  deleteAutomationForTarget,
  listAutomationsForTarget,
  updateAutomationForTarget
} from '../hosts/automation-host-client'
import {
  createAutomationAtDestination,
  updateAutomationAtDestination
} from '../hosts/automation-owner-action-runner'
import {
  dispatchAutomationDelete,
  dispatchAutomationReread,
  dispatchAutomationUpdate,
  toDispatchResult,
  type AutomationActionNotice,
  type AutomationDispatchContext,
  type AutomationDispatchResult
} from '../hosts/automation-row-action-dispatch'
import {
  revalidateAutomationCreateDestination,
  type AutomationCreateDestination
} from './automation-create-destination'
import {
  automationMoveKey,
  automationMoveRevision,
  revisedAutomationMoveFields,
  type AutomationMoveAttempt,
  type AutomationMoveInput
} from './automation-move-attempt'
import type { AutomationDraft } from './AutomationEditorDialog'
import type { AutomationHostTarget } from '../hosts/automation-host-client'
import type { AutomationAuthorityChangeReason } from '../hosts/automation-host-invalidation'
import type { AutomationSaveContext } from './automation-save-context'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'
import { normalizeAutomationPrecheck } from '#shared/automations/launch/automation-precheck'
import { canonicalAutomationSchedule } from '#shared/automations/scheduling/automation-schedule-canonical-form'
import { withoutIgnoredRruleParts } from '../../../../../shared/automations/scheduling/automation-schedule-parsing'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export type AutomationMoveOperationContext = {
  automationDispatchContext: AutomationDispatchContext
  editingRowKey: string | null
  automationDialogTarget: AutomationHostTarget
  draftAtOpen: AutomationDraft | null
  moveAttemptsRef: { current: Map<string, AutomationMoveAttempt> }
  invalidateWrittenHost: (
    ref: StableAutomationCatalogRef,
    reason: AutomationAuthorityChangeReason
  ) => void
}

type AutomationEditDestinationInput = {
  currentAutomation: Automation | null
  editingAutomationId: string | null
  editingDestination: {
    projectId: string
    destination: AutomationCreateDestination
  } | null
  draft: Pick<Automation, 'projectId' | 'workspaceId' | 'workspaceMode'> & {
    projectId: string
    workspaceId: string
  }
  targetEdited?: boolean
  rowKey: string | null
  automationDialogTarget: AutomationHostTarget
  editHostEntries: Parameters<typeof revalidateAutomationCreateDestination>[1]
  rowRecoveryHost: (rowKey: string | null) => { stableKey: string } | null
}

type AutomationEditDestinationResult =
  | {
      ok: true
      editDestination: AutomationDestination | undefined
      moveTarget: AutomationCreateDestination | null
      /** The host the save puts the row on, when that is not the one it is on now. */
      newHost: AutomationCreateDestination['entry'] | null
    }
  | { ok: false; notice: AutomationActionNotice }

/** Validates an edited row's destination and identifies a cross-authority move. */
export function resolveAutomationEditDestination(
  input: AutomationEditDestinationInput,
  t: Translate = translate
): AutomationEditDestinationResult {
  const destinationHostChanged =
    input.editingDestination !== null &&
    input.editingDestination.destination.entry.stableKey !==
      input.rowRecoveryHost(input.rowKey)?.stableKey
  const destinationChanged =
    input.targetEdited ??
    (input.currentAutomation !== null &&
      (destinationHostChanged ||
        input.currentAutomation.projectId !== input.draft.projectId ||
        input.currentAutomation.workspaceId !== (input.draft.workspaceId || null) ||
        input.currentAutomation.workspaceMode !== input.draft.workspaceMode))
  if (!input.editingAutomationId || !input.currentAutomation || !destinationChanged) {
    return { ok: true, editDestination: undefined, moveTarget: null, newHost: null }
  }
  if (!input.editingDestination || input.editingDestination.projectId !== input.draft.projectId) {
    return { ok: false, notice: unavailableDestinationNotice(t) }
  }
  const revalidated = revalidateAutomationCreateDestination(
    input.editingDestination.destination,
    input.editHostEntries
  )
  if (revalidated.status === 'stale') {
    return {
      ok: false,
      notice: {
        // Language packs written before {{host}} still use {host}.
        message: t(
          'auto.components.automations.createDestination.projectStale',
          '{{host}} changed while this form was open. Choose the project again before saving.',
          { host: revalidated.entry.label }
        ).replace('{host}', () => revalidated.entry.label),
        recovery: 'retry',
        severity: 'owner'
      }
    }
  }
  if (revalidated.status !== 'ready') {
    return { ok: false, notice: unavailableDestinationNotice(t) }
  }
  const sourceAuthorityKey =
    input.automationDialogTarget.kind === 'environment'
      ? automationAuthorityCatalogKey({
          kind: 'runtime',
          environmentId: input.automationDialogTarget.environmentId
        })
      : automationAuthorityCatalogKey({ kind: 'desktop' })
  const targetAuthorityKey = automationAuthorityCatalogKey(
    revalidated.authority.kind === 'runtime'
      ? { kind: 'runtime', environmentId: revalidated.authority.environmentId }
      : { kind: 'desktop' }
  )
  return {
    ok: true,
    editDestination: revalidated.destination,
    moveTarget: sourceAuthorityKey === targetAuthorityKey ? null : revalidated,
    newHost: destinationHostChanged ? revalidated.entry : null
  }
}

function unavailableDestinationNotice(t: Translate = translate): AutomationActionNotice {
  return {
    message: t(
      'auto.components.automations.createDestination.projectUnavailable',
      'Choose an available project on this host before saving.'
    ),
    recovery: 'retry',
    severity: 'owner'
  }
}

/** Creates a new copy first, then removes the source copy when moving hosts. */
export async function moveAutomationToDestination(
  context: AutomationMoveOperationContext,
  source: Automation | null,
  target: AutomationCreateDestination,
  input: AutomationMoveInput
): Promise<{ saved: AutomationDispatchResult<Automation>; originalRemoved: boolean }> {
  if (!source) {
    return {
      saved: {
        ok: false,
        notice: {
          message: translate(
            'auto.components.automations.AutomationsPage.ownerChanged',
            'This automation changed hosts. Refresh and try again.'
          ),
          recovery: 'retry',
          severity: 'owner'
        }
      },
      originalRemoved: false
    }
  }

  const owner = { authority: target.authority, selector: target.destination.selector }
  const operationKey = automationMoveKey(
    context.automationDialogTarget,
    source.id,
    target.entry.stableKey
  )
  const existing = input.workspaceMode === 'existing'
  // Matches what the destination stores, so a lost write that landed is recognized as ours.
  const definition = {
    ...input,
    name: input.name.trim(),
    workspaceId: existing ? input.workspaceId : null,
    baseBranch: existing ? null : input.baseBranch,
    setupDecision: existing ? undefined : input.setupDecision,
    setupTrustHash: existing ? undefined : input.setupTrustHash,
    reuseSession: existing && (input.reuseSession ?? false),
    precheck: normalizeAutomationPrecheck(input.precheck),
    // The destination refuses parts this host dropped (#45519).
    rrule: canonicalAutomationSchedule(withoutIgnoredRruleParts(input.rrule))
  }
  const attempts = context.moveAttemptsRef.current
  const previous = attempts.get(operationKey)
  const attempt: AutomationMoveAttempt = previous ?? {
    creationKey: createBrowserUuid(),
    seen: null,
    sent: [],
    draftAtOpen: context.draftAtOpen,
    openedFrom: { source, copy: source },
    confirmed: null
  }
  attempts.set(operationKey, attempt)
  // Its reply may be lost after it stored this revision. With a known copy it stores nothing.
  if (!attempt.seen) {
    attempt.sent.push(definition)
  }
  let saved = toDispatchResult(
    await createAutomationAtDestination(
      target.authority,
      { ...definition, creationKey: attempt.creationKey },
      target.destination
    )
  )
  if (!saved.ok) {
    return { saved, originalRemoved: false }
  }
  context.invalidateWrittenHost(target.entry.stableRef, 'definition')

  // A replayed create returns the previous copy, so bring it up to date before deleting the source.
  const revised = previous && revisedAutomationMoveFields(attempt, definition, saved.value)
  if (revised?.size) {
    attempt.sent.push(definition)
    saved = toDispatchResult(
      await updateAutomationAtDestination(
        owner,
        saved.value.id,
        automationMoveRevision(revised, definition, saved.value),
        revised.has('projectId') ? target.destination : undefined
      )
    )
    if (!saved.ok) {
      return { saved, originalRemoved: false }
    }
    context.invalidateWrittenHost(target.entry.stableRef, 'definition')
  }
  attempt.seen = saved.value
  attempt.sent = [definition]
  attempt.confirmed = { source, copy: saved.value }

  const removed = await dispatchAutomationDelete(
    context.automationDispatchContext,
    { rowKey: context.editingRowKey ?? '', automationId: source.id },
    () => deleteAutomationForTarget(source, context.automationDialogTarget)
  )
  if (removed.ok) {
    attempts.delete(operationKey)
    return { saved, originalRemoved: true }
  }

  // A transport error is not proof that deletion failed; verify the source copy.
  const reread = await dispatchAutomationReread(
    context.automationDispatchContext,
    { rowKey: context.editingRowKey ?? '', automationId: source.id },
    async () =>
      (await listAutomationsForTarget(context.automationDialogTarget)).find(
        (automation) => automation.id === source.id
      ) ?? null
  )
  if (reread.ok && reread.value === null) {
    attempts.delete(operationKey)
    return { saved, originalRemoved: true }
  }

  const message =
    reread.ok && reread.value
      ? 'Created on {host}, but the original could not be deleted. Remove it on the old host.'
      : 'Created on {host}, but the original deletion could not be verified. Check the old host before retrying.'
  toast.error(
    translate(
      reread.ok && reread.value
        ? 'auto.components.automations.AutomationsPage.moveOriginalKept'
        : 'auto.components.automations.AutomationsPage.moveOriginalUnverified',
      message
    ).replace('{host}', () => target.entry.authorityLabel)
  )
  return { saved, originalRemoved: false }
}

/** Writes a new automation through the destination's owner-qualified RPC. */
export async function createAutomationOnDestination(
  authority: AutomationAuthorityRef,
  input: AutomationCreateInput,
  target: AutomationCreateDestination,
  invalidateWrittenHost: AutomationMoveOperationContext['invalidateWrittenHost']
): Promise<AutomationDispatchResult<Automation>> {
  const result = toDispatchResult(
    await createAutomationAtDestination(authority, input, target.destination)
  )
  if (result.ok) {
    invalidateWrittenHost(target.entry.stableRef, 'definition')
  }
  return result
}

export async function saveExistingAutomation(
  context: AutomationSaveContext,
  automationId: string,
  currentAutomation: Automation | null,
  updates: AutomationUpdateInput,
  destination: AutomationDestination | undefined,
  fallbackTarget: AutomationHostTarget | null,
  rowKey: string | null
): Promise<AutomationDispatchResult<Automation>> {
  return await dispatchAutomationUpdate(
    context.destination.automationDispatchContext,
    { rowKey: rowKey ?? '', automationId },
    updates,
    () => {
      if (!currentAutomation) {
        throw new Error(
          translate(
            'auto.components.automations.AutomationsPage.ownerChanged',
            'This automation changed hosts. Refresh and try again.'
          )
        )
      }
      return updateAutomationForTarget(currentAutomation, updates, fallbackTarget)
    },
    'save',
    destination
  )
}

export function showAutomationSavedToast(
  moveTarget: AutomationCreateDestination | null,
  editingAutomationId: string | null
): void {
  toast.success(
    moveTarget
      ? // Language packs written before {{host}} still use {host}.
        translate(
          'auto.components.automations.AutomationsPage.moved',
          'Automation moved to {{host}}.',
          { host: moveTarget.entry.authorityLabel }
        ).replace('{host}', () => moveTarget.entry.authorityLabel)
      : editingAutomationId !== null
        ? translate('auto.components.automations.AutomationsPage.244727e655', 'Automation updated.')
        : translate('auto.components.automations.AutomationsPage.2a20596d6b', 'Automation saved.')
  )
}
