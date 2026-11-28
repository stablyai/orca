import { useRef, useState } from 'react'
import type {
  ArtifactCloudOperation,
  ArtifactListItem
} from '../../../../shared/artifacts/artifacts'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { artifactName } from './artifact-display-labels'
import { artifactAccountIdentity } from './useArtifactPagination'

const LOCAL_RUNTIME = { kind: 'local' } as const
const NO_SLUGS: ReadonlySet<string> = new Set()

/** One delete operation's own reservation; a fresh symbol per operation, so no two compare equal. */
type OperationToken = symbol
/** The one running delete operation; `token` is that operation's own reservation. */
type DeletingState = {
  token: OperationToken
  identity: string
  slugs: ReadonlySet<string>
}
type AnnouncementState = { identity: string; count: number; seq: number }
type BatchOutcome = {
  deletedCount: number
  failed: { item: ArtifactListItem; untried: number } | null
}

/** One settled batch's deleted count, for its live region; `seq` re-announces an equal count. */
export type ArtifactDeletionAnnouncement = { count: number; seq: number }

function withoutSlug(current: DeletingState | null, token: OperationToken, slug: string) {
  if (current?.token !== token || !current.slugs.has(slug)) {
    return current
  }
  const slugs = new Set(current.slugs)
  slugs.delete(slug)
  return { ...current, slugs }
}

function uniqueBySlug(items: readonly ArtifactListItem[]): ArtifactListItem[] {
  const seen = new Set<string>()
  return items.filter(
    ({ artifact }) => !seen.has(artifact.slug) && Boolean(seen.add(artifact.slug))
  )
}

/** Module-level so the hook stays compilable: React Compiler cannot lower try/catch with a throw. */
async function deleteOneArtifact(
  slug: string,
  requestedAccountIsCurrent: () => boolean,
  refreshAuth: () => Promise<unknown>
): Promise<'deleted' | 'stale' | 'failed'> {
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

/** Module-level for the same reason (no try/finally in the hook). Releases the lock only if it is still
 * this operation's own reservation, so a late finish never frees a lock it does not hold. */
async function runReserved<T>(
  lock: { current: OperationToken | null },
  token: OperationToken,
  run: () => Promise<T>,
  release: () => void
): Promise<T> {
  try {
    return await run()
  } finally {
    if (lock.current === token) {
      lock.current = null
    }
    release()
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
  deleteArtifacts: (items: readonly ArtifactListItem[]) => Promise<void>
  /** Set once per settled batch from the batch's own outcome; null for another account's batch. */
  deletedAnnouncement: ArtifactDeletionAnnouncement | null
} {
  const t = useTranslate()
  const settings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const confirm = useConfirmationDialog()
  // Why a ref beside the state: two invocations in one render (or two queued confirms) both read the
  // same render state, so only a synchronous reservation can keep the second from sending again.
  const inFlightRef = useRef<OperationToken | null>(null)
  // The error text this hook last set, so a retry clears its own message but never a load error.
  const ownErrorRef = useRef<string | null>(null)
  const [deleting, setDeleting] = useState<DeletingState | null>(null)
  const [announcement, setAnnouncement] = useState<AnnouncementState | null>(null)
  if (announcement !== null && announcement.identity !== accountIdentity) {
    // Reset on account switch, so switching back never re-reads the other session's outcome.
    setAnnouncement(null)
  }
  const deletingSlugs = deleting?.identity === accountIdentity ? deleting.slugs : NO_SLUGS

  const deleteArtifacts = async (requested: readonly ArtifactListItem[]): Promise<void> => {
    if (inFlightRef.current !== null) {
      return
    }
    // The set the user acted on decides the confirm: more than one always asks.
    const items = uniqueBySlug(requested)
    const requestedIdentity = accountIdentity
    if (items.length === 0 || !requestedIdentity) {
      return
    }
    const bulk = items.length > 1
    // Reserved before the confirm opens, so a second Delete queued behind it is dropped rather than
    // re-sending rows this operation is about to delete. Released only by this operation.
    const token: OperationToken = Symbol('artifact-delete')
    inFlightRef.current = token
    const requestedAccountIsCurrent = (): boolean =>
      artifactAccountIdentity(useAppStore.getState().orcaProfileAuthStatus) === requestedIdentity

    const confirmed = async (): Promise<boolean> => {
      // Why: "Don't ask again" was given for one artifact at a time; it never waives a bulk confirm.
      if (!bulk && settings?.skipDeleteArtifactConfirm) {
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

    const run = async (): Promise<BatchOutcome | null> => {
      // Re-checked after the confirm: the account may have switched, or the reservation moved on.
      if (!(await confirmed()) || inFlightRef.current !== token || !requestedAccountIsCurrent()) {
        return null
      }
      return deleteReserved()
    }

    const deleteReserved = async (): Promise<BatchOutcome> => {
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
      let deletedCount = 0
      for (const [index, item] of items.entries()) {
        const slug = item.artifact.slug
        if (!requestedAccountIsCurrent()) {
          break
        }
        const outcome = await deleteOneArtifact(slug, requestedAccountIsCurrent, refreshAuth)
        if (outcome === 'deleted') {
          removeArtifact(requestedIdentity, slug)
          deletedCount += 1
        }
        setDeleting((current) => withoutSlug(current, token, slug))
        if (outcome === 'failed') {
          return {
            deletedCount,
            failed: { item, untried: items.length - index - 1 }
          }
        }
      }
      return { deletedCount, failed: null }
    }
    const outcome = await runReserved(inFlightRef, token, run, () =>
      setDeleting((current) => (current?.token === token ? null : current))
    )
    if (!outcome || !requestedAccountIsCurrent()) {
      return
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
  }

  return {
    deleteBusy: deleting !== null,
    deletingSlugs,
    deleteArtifacts,
    deletedAnnouncement: announcement
  }
}
