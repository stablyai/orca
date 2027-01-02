import {
  pickCheckedSetupApproval,
  type CheckedSetupApproval
} from '../../../../../../shared/worktree/creation/approved-setup-hashes'
import { useAppStore } from '@/store/index'
import { MODAL_DISMISSED_KEY } from '@/store/slices/ui/modal-slot-dismissal'
import { inspectRequiredWorkspaceSetup as resolveDirectSetupDecision } from '../setup/workspace-setup-preparation'
import type { WorkspaceSetupInspection as DirectSetupInspection } from '../setup/workspace-setup-preparation'
import { confirmWorkspaceSetupDecision } from '../setup/workspace-setup-trust'
import { withClientSetupSettings } from '@/store/slices/worktrees/create/client-hook-settings'
import { resolveClientHookSettingsSupported } from '../setup/folder-setup-support'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { SetupDecision } from '../../../../../../shared/worktree/create-types'
import type { SetupHooksCreateSource } from '../../../../../../shared/worktree/setup-hooks-create-source'

export type DirectWorkItemLaunchResult = boolean | 'cancelled'

let nextRequestId = 0

export type DirectWorkItemSetupRequest = {
  id: number
  repoName: string
  inspection: Exclude<DirectSetupInspection, { kind: 'decided' }>
  inspect: () => Promise<DirectSetupInspection>
  choose: (decision: SetupDecision) => void
  cancel: () => void
  isPending: () => boolean
}

/** Only the original launch creates/delivers; this slot returns its setup choice. */
function requestDirectWorkItemSetup(
  repoName: string,
  inspection: DirectWorkItemSetupRequest['inspection'],
  inspect: DirectWorkItemSetupRequest['inspect'],
  signal?: AbortSignal
): Promise<SetupDecision | 'cancelled'> {
  if (signal?.aborted) {
    return Promise.resolve('cancelled')
  }
  return new Promise((resolve) => {
    let pending = true
    const finish = (decision: SetupDecision | 'cancelled'): void => {
      if (!pending) {
        return
      }
      pending = false
      signal?.removeEventListener('abort', cancel)
      resolve(decision)
      // Slot eviction has already installed its successor; never close that modal.
      if (useAppStore.getState().modalData?.directSetup === request) {
        useAppStore.getState().closeModal()
      }
    }
    const cancel = (): void => finish('cancelled')
    const request: DirectWorkItemSetupRequest = {
      id: ++nextRequestId,
      repoName,
      inspection,
      inspect,
      choose: finish,
      cancel,
      isPending: () => pending
    }
    signal?.addEventListener('abort', cancel, { once: true })
    useAppStore.getState().openModal('new-workspace-composer', {
      directSetup: request,
      [MODAL_DISMISSED_KEY]: cancel
    })
  })
}

/** The setup choice only; the trust read waits for the start point (`confirmDirectWorkItemSetup`). */
export async function prepareDirectWorkItemSetup(
  repo: Repo,
  ownerHostId: ExecutionHostId,
  signal?: AbortSignal,
  onSetupRequired?: () => void
): Promise<SetupDecision | 'cancelled' | 'review-request'> {
  const inspectSetup = async (): Promise<DirectSetupInspection> => {
    const clientHookSettingsSupported = await resolveClientHookSettingsSupported(repo).catch(
      () => null
    )
    // A later probe may succeed and send this window's script, so nothing is decided yet.
    if (clientHookSettingsSupported === null) {
      return { kind: 'unavailable' }
    }
    const setupRepo = clientHookSettingsSupported
      ? (withClientSetupSettings(repo, useAppStore.getState().repos) ?? repo)
      : repo
    return resolveDirectSetupDecision(repo.id, setupRepo, ownerHostId)
  }
  const inspection = await inspectSetup()
  if (signal?.aborted) {
    return 'cancelled'
  }
  if (inspection.kind !== 'decided' && onSetupRequired) {
    onSetupRequired()
    return 'review-request'
  }
  const decision =
    inspection.kind === 'decided'
      ? inspection.decision
      : await requestDirectWorkItemSetup(repo.displayName, inspection, inspectSetup, signal)
  if (decision === 'cancelled' || signal?.aborted) {
    return 'cancelled'
  }
  return decision
}

export async function confirmDirectWorkItemSetup(
  repo: Repo,
  ownerHostId: ExecutionHostId,
  decision: SetupDecision,
  createSource: SetupHooksCreateSource,
  signal?: AbortSignal
): Promise<({ setupDecision: SetupDecision } & CheckedSetupApproval) | 'cancelled'> {
  const confirmed = await confirmWorkspaceSetupDecision(
    useAppStore.getState(),
    repo.id,
    decision,
    ownerHostId,
    () => signal?.aborted === true,
    signal,
    createSource
  )
  if (confirmed === 'cancelled') {
    return 'cancelled'
  }
  return { setupDecision: confirmed.setupDecision, ...pickCheckedSetupApproval(confirmed) }
}
