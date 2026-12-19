import { useRef, useState } from 'react'
import type {
  ArtifactCloudOperation,
  ArtifactListItem
} from '../../../../shared/artifacts/artifacts'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { artifactName } from './artifact-display-labels'
import { artifactAccountIdentity } from './useArtifactPagination'
import {
  artifactDeleteNeedsConfirm,
  deleteArtifactBatch,
  reserveArtifactDelete,
  runReservedArtifactDelete,
  uniqueArtifactsBySlug,
  type ArtifactDeleteBatchOutcome,
  type ArtifactDeleteOutcome
} from './artifact-delete-batch'
import { appStoreActions } from '@/store/actions'

const LOCAL_RUNTIME = { kind: 'local' } as const
const NO_SLUGS: ReadonlySet<string> = new Set()

/** The one running delete operation; `token` is that operation's own reservation. */
type DeletingState = {
  token: symbol
  identity: string
  slugs: ReadonlySet<string>
}
type AnnouncementState = { identity: string; count: number; seq: number }

/** One settled batch's deleted count, for its live region; `seq` re-announces an equal count. */
export type ArtifactDeletionAnnouncement = { count: number; seq: number }

function withoutSlug(current: DeletingState | null, token: symbol, slug: string) {
  if (current?.token !== token || !current.slugs.has(slug)) {
    return current
  }
  const slugs = new Set(current.slugs)
  slugs.delete(slug)
  return { ...current, slugs }
}

/** Module-level so the hook stays compilable: React Compiler cannot lower try/catch with a throw. */
async function deleteOneArtifact(
  slug: string,
  requestedAccountIsCurrent: () => boolean,
  refreshAuth: () => Promise<unknown>
): Promise<ArtifactDeleteOutcome> {
  try {
    const result = await callRuntimeRpc<ArtifactCloudOperation<void>>(
      LOCAL_RUNTIME,
      'artifacts.delete',
      { id: slug }
    )
    if (!requestedAccountIsCurrent()) {
      return 'stale'
    }
    if (result.status !== 'ok') {
      await refreshAuth()
      console.error('Failed to delete artifact:', result.status)
      return 'failed'
    }
    return 'deleted'
  } catch (deleteError) {
    console.error('Failed to delete artifact:', deleteError)
    return 'failed'
  }
}

/** One confirm for any number of artifacts, then deletes them one at a time so a failure stops the rest.
 * Batch-wide: one delete operation runs at a time; `deleteBusy` disables every Delete while it runs. */
export function useArtifactDeletion({
  accountIdentity,
  refreshAuth,
  removeArtifact,
  setError
}: {
  accountIdentity: string | null
  refreshAuth: () => Promise<unknown>
  removeArtifact: (identity: string, slug: string) => void
  setError: React.Dispatch<React.SetStateAction<string | null>>
}): {
  /** A delete operation is running (any account): every Delete control is disabled until it settles. */
  deleteBusy: boolean
  /** The current account's rows the running operation has not finished yet. */
  deletingSlugs: ReadonlySet<string>
  /** Returns true when at least one row was removed for the current account. */
  deleteArtifacts: (items: readonly ArtifactListItem[]) => Promise<boolean>
  /** Set once per settled batch from the batch's own outcome; null for another account's batch. */
  deletedAnnouncement: ArtifactDeletionAnnouncement | null
} {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const confirm = useConfirmationDialog()
  // The one running operation's token (see reserveArtifactDelete for why a ref, not state).
  const deleteLock = useRef<symbol | null>(null)
  // The error text this hook last set, so a retry clears its own message but never a load error.
  const ownErrorRef = useRef<string | null>(null)
  const [deleting, setDeleting] = useState<DeletingState | null>(null)
  const [announcement, setAnnouncement] = useState<AnnouncementState | null>(null)
  if (announcement !== null && announcement.identity !== accountIdentity) {
    // Reset on account switch, so switching back never re-reads the other session's outcome.
    setAnnouncement(null)
  }
  const deletingSlugs = deleting?.identity === accountIdentity ? deleting.slugs : NO_SLUGS

  const deleteArtifacts = async (requested: readonly ArtifactListItem[]): Promise<boolean> => {
    // The set the user acted on decides the confirm: more than one always asks.
    // External entries live in the host's bucket, which Orca only reads.
    const items = uniqueArtifactsBySlug(requested).filter(
      ({ artifact }) => artifact.source !== 'external'
    )
    const requestedIdentity = accountIdentity
    if (items.length === 0 || !requestedIdentity) {
      return false
    }
    // Reserved before the confirm opens, so a second Delete queued behind it is dropped rather than
    // re-sending rows this operation is about to delete. Released only by this operation.
    const token = reserveArtifactDelete(deleteLock)
    if (!token) {
      return false
    }
    const bulk = items.length > 1
    const requestedAccountIsCurrent = (): boolean =>
      artifactAccountIdentity(useAppStore.getState().orcaProfileAuthStatus) === requestedIdentity

    const confirmed = async (): Promise<boolean> => {
      if (!artifactDeleteNeedsConfirm(items.length, settings?.skipDeleteArtifactConfirm ?? false)) {
        return true
      }
      return confirm({
        title: t('common.delete', 'Delete'),
        description: bulk
          ? t(
              'auto.components.artifacts.ArtifactsPage.deleteManyDescription',
              '{{count}} artifacts will no longer be available at their public links.',
              {
                count: items.length,
                defaultValue_one:
                  '{{count}} artifact will no longer be available at its public link.'
              }
            )
          : t(
              'auto.components.artifacts.ArtifactsPage.deleteDescription',
              '“{{name}}” will no longer be available at its public link.',
              { name: artifactName(items[0]) }
            ),
        confirmLabel: t('auto.components.artifacts.ArtifactsPage.delete', 'Delete'),
        confirmVariant: 'destructive',
        dontAskAgain: bulk
          ? undefined
          : {
              onConfirmed: () =>
                persistConfirmationSkipPreference({
                  updates: { skipDeleteArtifactConfirm: true },
                  settingsSectionId: 'general-skip-delete-artifact-confirm',
                  updateSettings,
                  openSettingsPage,
                  openSettingsTarget
                })
            }
      })
    }

    const run = async (): Promise<ArtifactDeleteBatchOutcome | null> => {
      // Re-checked after the confirm: the account may have switched, or the reservation moved on.
      if (!(await confirmed()) || deleteLock.current !== token || !requestedAccountIsCurrent()) {
        return null
      }
      return deleteReserved()
    }

    const deleteReserved = (): Promise<ArtifactDeleteBatchOutcome> => {
      const staleError = ownErrorRef.current
      if (staleError !== null) {
        // A retry clears the last failure, so a repeat failure re-inserts the alert and is read again.
        ownErrorRef.current = null
        setError((current) => (current === staleError ? null : current))
      }
      setDeleting({
        token,
        identity: requestedIdentity,
        slugs: new Set(items.map(({ artifact }) => artifact.slug))
      })
      return deleteArtifactBatch(items, {
        deleteOne: (slug) => deleteOneArtifact(slug, requestedAccountIsCurrent, refreshAuth),
        isCurrent: requestedAccountIsCurrent,
        onSettled: (slug, outcome) => {
          if (outcome === 'deleted') {
            removeArtifact(requestedIdentity, slug)
          }
          setDeleting((current) => withoutSlug(current, token, slug))
        }
      })
    }
    const outcome = await runReservedArtifactDelete(deleteLock, token, run, () =>
      setDeleting((current) => (current?.token === token ? null : current))
    )
    if (!outcome || !requestedAccountIsCurrent()) {
      return false
    }
    const { deletedCount, failed } = outcome
    if (deletedCount > 0) {
      setAnnouncement((current) => ({
        identity: requestedIdentity,
        count: deletedCount,
        seq: (current?.seq ?? 0) + 1
      }))
    }
    if (failed) {
      // The failed row and any rows after it stay listed and checked, so the batch can be retried.
      const message = !bulk
        ? t(
            'auto.components.artifacts.ArtifactsPage.deleteFailed',
            'Could not delete the artifact.'
          )
        : failed.untried === 0
          ? t(
              'auto.components.artifacts.ArtifactsPage.deleteNamedFailed',
              'Could not delete “{{name}}”.',
              { name: artifactName(failed.item) }
            )
          : t(
              'auto.components.artifacts.ArtifactsPage.deleteBatchStopped',
              'Could not delete “{{name}}”. {{count}} more were not deleted.',
              {
                name: artifactName(failed.item),
                count: failed.untried,
                defaultValue_one: 'Could not delete “{{name}}”. {{count}} more was not deleted.'
              }
            )
      ownErrorRef.current = message
      setError(message)
    }
    return deletedCount > 0
  }

  return {
    deleteBusy: deleting !== null,
    deletingSlugs,
    deleteArtifacts,
    deletedAnnouncement: announcement
  }
}
