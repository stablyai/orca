import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import type {
  WorkspaceCleanupProfileStorageStatus,
  WorkspaceCleanupTemporaryPreview
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import {
  WorkspaceCleanupStorageReclaimDetails,
  WorkspaceCleanupStorageHeldSummary
} from './workspace-cleanup-storage-reclaim-details'

type Review = {
  discardGeneratedOutputs: boolean
  includeLegacyScratch: boolean
  expireGitSandboxes: boolean
  preview: WorkspaceCleanupTemporaryPreview | null
  checking: boolean
  starting: boolean
  failure: 'preview' | 'start' | null
}

export function WorkspaceCleanupStorageReclaim({
  supported,
  supportsScratchCleanup,
  busy,
  measurementRunning,
  job,
  preview,
  cleanup
}: {
  supported: boolean
  supportsScratchCleanup: boolean
  busy: boolean
  measurementRunning: boolean
  job: WorkspaceCleanupProfileStorageStatus['temporaryCleanup']
  preview: (
    discardGeneratedOutputs: boolean,
    signal: AbortSignal,
    includeLegacyScratch?: boolean,
    expireGitSandboxes?: boolean
  ) => Promise<WorkspaceCleanupTemporaryPreview>
  cleanup: (
    discardGeneratedOutputs: boolean,
    includeLegacyScratch?: boolean,
    expireGitSandboxes?: boolean
  ) => Promise<boolean>
}): React.JSX.Element | null {
  const t = useTranslate()
  const mounted = useMountedRef()
  const generation = useRef(0)
  const request = useRef<AbortController | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const load = async (
    discardGeneratedOutputs: boolean,
    includeLegacyScratch = false,
    expireGitSandboxes = false
  ): Promise<void> => {
    request.current?.abort()
    const abort = new AbortController()
    request.current = abort
    const current = ++generation.current
    setReview({
      discardGeneratedOutputs,
      includeLegacyScratch,
      expireGitSandboxes,
      preview: null,
      checking: true,
      starting: false,
      failure: null
    })
    try {
      const result = await preview(
        discardGeneratedOutputs,
        abort.signal,
        includeLegacyScratch,
        expireGitSandboxes
      )
      if (mounted.current && generation.current === current) {
        setReview({
          discardGeneratedOutputs,
          includeLegacyScratch,
          expireGitSandboxes,
          preview: result,
          checking: false,
          starting: false,
          failure: null
        })
      }
    } catch {
      if (mounted.current && generation.current === current && !abort.signal.aborted) {
        setReview({
          discardGeneratedOutputs,
          includeLegacyScratch,
          expireGitSandboxes,
          preview: null,
          checking: false,
          starting: false,
          failure: 'preview'
        })
      }
    }
  }
  const close = (): void => {
    if (review?.starting) {
      return
    }
    generation.current += 1
    request.current?.abort()
    setReview(null)
  }
  const confirm = async (): Promise<void> => {
    if (!review?.preview || review.checking || review.starting) {
      return
    }
    const current = ++generation.current
    setReview({ ...review, starting: true, failure: null })
    try {
      const started = await cleanup(
        review.discardGeneratedOutputs,
        review.includeLegacyScratch,
        review.expireGitSandboxes
      )
      if (mounted.current && generation.current === current) {
        setReview(started ? null : { ...review, starting: false, failure: 'start' })
      }
    } catch {
      if (mounted.current && generation.current === current) {
        setReview({ ...review, starting: false, failure: 'start' })
      }
    }
  }
  if (!supported && !review && !job) {
    return null
  }
  const candidates = review?.preview?.candidates ?? []
  return (
    <>
      <SettingsRow
        label={t(
          'components.settings.workspaceCleanup.storage.reclaim.title',
          'Clean temporary files'
        )}
        description={t(
          'components.settings.workspaceCleanup.storage.reclaim.description',
          'Review expired temporary files. Disposable Git copies and build caches in old report folders are separate options; reports stay in place.'
        )}
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={!supported || busy || measurementRunning || job?.running}
            onClick={() => void load(false)}
          >
            {job?.running ? (
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            ) : null}
            {t('components.settings.workspaceCleanup.storage.reclaim.review', 'Review cleanup')}
          </Button>
        }
      />
      {job?.running ? (
        <p role="status" className="py-3 text-settings-detail text-muted-foreground">
          {t(
            'components.settings.workspaceCleanup.storage.reclaim.running',
            'Temporary cleanup is running on the selected computer. You can close this page.'
          )}
        </p>
      ) : null}
      {job?.result ? (
        <p role="status" className="py-3 text-settings-detail text-muted-foreground">
          {t(
            'components.settings.workspaceCleanup.storage.reclaim.result',
            'Last temporary cleanup: {{removed}} removed, {{failed}} failed.',
            job.result
          )}
          {job.result.incomplete ? (
            <>
              {' '}
              {t(
                'components.settings.workspaceCleanup.storage.reclaim.resultIncomplete',
                'Some temporary files could not be checked and were kept. Review cleanup again to retry.'
              )}
            </>
          ) : null}
        </p>
      ) : null}
      <WorkspaceCleanupStorageHeldSummary blocked={job?.result?.blocked} />
      {job?.error ? (
        <p role="alert" className="py-3 text-settings-detail text-destructive">
          {job.error}
        </p>
      ) : null}
      <Dialog
        open={review !== null}
        onOpenChange={(open) => {
          if (!open) {
            close()
          }
        }}
      >
        <DialogContent
          surface="security"
          showCloseButton={!review?.starting}
          className="sm:max-w-2xl"
        >
          <DialogHeader>
            <DialogTitle>
              {t(
                'components.settings.workspaceCleanup.storage.reclaim.confirmTitle',
                'Review temporary cleanup'
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                'components.settings.workspaceCleanup.storage.reclaim.scope',
                'Only eligible data selected below is permanently removed. Active or unverified sessions are kept. Report cleanup removes verified build caches while keeping reports, source files and Git history. Every item is rechecked before deletion.'
              )}
            </DialogDescription>
          </DialogHeader>
          <label className="flex items-start gap-3 text-sm">
            <Checkbox
              checked={review?.discardGeneratedOutputs ?? false}
              disabled={review?.starting}
              onCheckedChange={(checked) =>
                void load(
                  checked === true,
                  review?.includeLegacyScratch ?? false,
                  review?.expireGitSandboxes ?? false
                )
              }
            />
            <span>
              {t(
                'components.settings.workspaceCleanup.storage.reclaim.generatedOptIn',
                'Include verified build caches in old temporary copies.'
              )}
            </span>
          </label>
          {supportsScratchCleanup ? (
            <label className="flex items-start gap-3 text-sm">
              <Checkbox
                checked={review?.expireGitSandboxes ?? false}
                disabled={review?.starting}
                onCheckedChange={(checked) =>
                  void load(
                    review?.discardGeneratedOutputs ?? false,
                    review?.includeLegacyScratch ?? false,
                    checked === true
                  )
                }
              />
              <span>
                {t(
                  'components.settings.workspaceCleanup.storage.reclaim.expireGitOptIn',
                  'Include disposable Git copies idle for seven days, permanently deleting their source files and Git history.'
                )}
              </span>
            </label>
          ) : null}
          {supportsScratchCleanup ? (
            <label className="flex items-start gap-3 text-sm">
              <Checkbox
                checked={review?.includeLegacyScratch ?? false}
                disabled={review?.starting}
                onCheckedChange={(checked) =>
                  void load(
                    review?.discardGeneratedOutputs ?? false,
                    checked === true,
                    review?.expireGitSandboxes ?? false
                  )
                }
              />
              <span>
                {t(
                  'components.settings.workspaceCleanup.storage.reclaim.legacyScratchOptIn',
                  'Also clean verified build caches in old chat-scratch copies. Keep reports, source files and Git history.'
                )}
              </span>
            </label>
          ) : null}
          {review?.checking ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
              {t(
                'components.settings.workspaceCleanup.storage.reclaim.checking',
                'Checking temporary files…'
              )}
            </p>
          ) : null}
          {review?.failure ? (
            <p role="alert" className="text-sm text-destructive">
              {!supported
                ? t(
                    'components.settings.workspaceCleanup.storage.reclaim.unsupported',
                    'Update this computer to clean temporary files.'
                  )
                : review.failure === 'preview'
                  ? t(
                      'components.settings.workspaceCleanup.storage.reclaim.previewFailed',
                      'Could not check temporary files. Try again when the computer is available.'
                    )
                  : t(
                      'components.settings.workspaceCleanup.storage.reclaim.startFailed',
                      'Cleanup could not be confirmed. Close this review and check the selected computer before trying again.'
                    )}
            </p>
          ) : null}
          {review?.preview ? (
            <WorkspaceCleanupStorageReclaimDetails preview={review.preview} />
          ) : null}
          <DialogFooter>
            <Button variant="outline" disabled={review?.starting} onClick={close}>
              {t('components.settings.workspaceCleanup.enable.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={
                !supported || review?.checking || review?.starting || candidates.length === 0
              }
              onClick={() => void confirm()}
            >
              {review?.starting ? (
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
              ) : null}
              {t(
                'components.settings.workspaceCleanup.storage.reclaim.confirm',
                'Clean eligible temporary files'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
