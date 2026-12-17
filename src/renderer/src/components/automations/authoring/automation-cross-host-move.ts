import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  Automation,
  AutomationCreateInput
} from '../../../../../shared/automations/automation-definition'
import { AUTOMATION_SAFE_MOVE_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import type { StableAutomationCatalogRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import { automationDefinitionVersion } from '../../../../../shared/automations/ownership/automation-owner-precondition'
import { withoutIgnoredRruleParts } from '../../../../../shared/automations/scheduling/automation-schedule-parsing'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { assertAuthorityCapability } from '../hosts/automation-capability-probe'
import { capturedAutomationOwner } from '../hosts/automation-captured-owner'
import {
  listAutomationsForTarget,
  type AutomationHostTarget
} from '../hosts/automation-host-client'
import type { AutomationAuthorityChangeReason } from '../hosts/automation-host-invalidation'
import { createAutomationAtDestination } from '../hosts/automation-owner-action-runner'
import { commitAutomationMove } from '../hosts/automation-authority-rpc'
import {
  dispatchAutomationDelete,
  dispatchAutomationReread,
  toDispatchResult,
  type AutomationDispatchContext,
  type AutomationDispatchResult
} from '../hosts/automation-row-action-dispatch'
import type { AutomationCreateDestination } from './automation-create-destination'

export type AutomationMoveOperationContext = {
  automationDispatchContext: AutomationDispatchContext
  editingRowKey: string | null
  automationDialogTarget: AutomationHostTarget
  moveCreationKeysRef: { current: Map<string, string> }
  invalidateWrittenHost: (
    ref: StableAutomationCatalogRef,
    reason: AutomationAuthorityChangeReason
  ) => void
}

type MoveResult = { saved: AutomationDispatchResult<Automation>; originalRemoved: boolean }

function failedMove(message: string): MoveResult {
  return {
    saved: { ok: false, notice: { message, recovery: 'retry', severity: 'failure' } },
    originalRemoved: false
  }
}

export async function moveAutomationToDestination(
  context: AutomationMoveOperationContext,
  source: Automation | null,
  target: AutomationCreateDestination,
  input: AutomationCreateInput
): Promise<MoveResult> {
  if (!source) {
    return failedMove(
      translate(
        'auto.components.automations.AutomationsPage.ownerChanged',
        'This automation changed hosts. Refresh and try again.'
      )
    )
  }

  const sourceAuthority =
    capturedAutomationOwner(context.automationDispatchContext.capturedOwners, context.editingRowKey)
      .authority ?? context.automationDispatchContext.authority
  const updateRequired = translate(
    'auto.components.automations.AutomationsPage.moveRequiresHostUpdate',
    'Both hosts need a newer version of Orca to safely move this automation.'
  )
  try {
    await Promise.all(
      [sourceAuthority, target.authority].map((authority) =>
        assertAuthorityCapability(
          authority,
          AUTOMATION_SAFE_MOVE_RUNTIME_CAPABILITY,
          updateRequired
        )
      )
    )
  } catch (error) {
    return failedMove(error instanceof Error ? error.message : String(error))
  }

  const sourceVersion = automationDefinitionVersion(source)
  const operationKey = JSON.stringify([source.id, sourceVersion, target.entry.stableKey])
  const creationKeys = context.moveCreationKeysRef.current
  const creationKey = creationKeys.get(operationKey) ?? createNonSecureContextUuid()
  creationKeys.set(operationKey, creationKey)
  const created = toDispatchResult(
    await createAutomationAtDestination(
      target.authority,
      {
        ...input,
        enabled: false,
        startDir: sourceVersion.startDir,
        timezoneExplicit: source.timezoneExplicit,
        rrule: withoutIgnoredRruleParts(input.rrule),
        creationKey
      },
      target.destination
    )
  )
  if (!created.ok) {
    return { saved: created, originalRemoved: false }
  }
  context.invalidateWrittenHost(target.entry.stableRef, 'definition')

  const staged = created.value
  const destinationChanged = translate(
    'auto.components.automations.AutomationsPage.moveFolderUnverified',
    'The destination did not confirm a paused copy with the saved start folder. The original was kept.'
  )
  if (!staged?.id || !Number.isFinite(staged.updatedAt) || staged.enabled !== false) {
    return failedMove(destinationChanged)
  }
  const stagedVersion = automationDefinitionVersion(staged)
  const commitDestination = (action: 'verify' | 'delete' | 'enable') =>
    commitAutomationMove(target.authority, staged.id, target.destination, stagedVersion, action)
  const discardStaged = async (): Promise<void> => {
    try {
      const discarded = await commitDestination('delete')
      if (discarded.removed === true) {
        creationKeys.delete(operationKey)
        context.invalidateWrittenHost(target.entry.stableRef, 'definition')
        return
      }
    } catch (error) {
      console.warn('[automations] Could not remove a paused move copy', error)
    }
    toast.error(
      translate(
        'auto.components.automations.AutomationsPage.moveStagedCopyKept',
        'The paused copy could not be removed. Check the destination host before retrying.'
      )
    )
  }
  if (stagedVersion.startDir !== sourceVersion.startDir) {
    await discardStaged()
    return failedMove(destinationChanged)
  }
  try {
    const { automation } = await commitDestination('verify')
    if (
      automation?.id !== staged.id ||
      automation.enabled !== false ||
      (automation.startDir ?? null) !== sourceVersion.startDir
    ) {
      throw new Error('The destination did not confirm the saved automation.')
    }
  } catch (error) {
    console.warn('[automations] Could not verify the paused move copy', error)
    await discardStaged()
    return failedMove(destinationChanged)
  }

  const row = { rowKey: context.editingRowKey ?? '', automationId: source.id }
  const removed = await dispatchAutomationDelete(
    context.automationDispatchContext,
    row,
    async () => {
      const result = await commitAutomationMove(
        sourceAuthority,
        source.id,
        undefined,
        sourceVersion,
        'delete'
      )
      if (result.removed !== true) {
        throw new Error('Could not confirm the original automation was removed.')
      }
    },
    sourceVersion
  )
  if (!removed.ok) {
    const reread = await dispatchAutomationReread(
      context.automationDispatchContext,
      row,
      async () =>
        (await listAutomationsForTarget(context.automationDialogTarget)).find(
          (automation) => automation.id === source.id
        ) ?? null
    )
    if (reread.ok && reread.value) {
      await discardStaged()
      return { saved: removed, originalRemoved: false }
    }
    return failedMove(
      translate(
        'auto.components.automations.AutomationsPage.moveOriginalUnverified',
        'Created on {host}, but the original deletion could not be verified. Check the old host before retrying.'
      ).replace('{host}', () => target.entry.authorityLabel)
    )
  }

  creationKeys.delete(operationKey)
  if (!sourceVersion.enabled) {
    return { saved: created, originalRemoved: true }
  }
  try {
    const { automation } = await commitDestination('enable')
    if (automation?.id === staged.id && automation.enabled) {
      context.invalidateWrittenHost(target.entry.stableRef, 'definition')
      return { saved: { ok: true, value: automation }, originalRemoved: true }
    }
  } catch (error) {
    console.warn('[automations] Could not enable the moved automation', error)
  }
  toast.error(
    translate(
      'auto.components.automations.AutomationsPage.moveActivationUnverified',
      'The automation moved, but it could not be confirmed as enabled. Check it on the destination host.'
    )
  )
  return { saved: created, originalRemoved: true }
}
