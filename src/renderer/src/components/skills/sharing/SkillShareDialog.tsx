import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ignoreHeldKey } from '@/components/ui/held-key-guard'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  SKILL_SHARE_NAME_TAKEN_ERROR,
  type SkillSharePreview,
  type SkillShareProgress
} from '#shared/skills/sharing/skill-sharing-contract'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'
import {
  SkillShareDialogHeader,
  SkillSharePreparationReview,
  SkillSharePublishProgress,
  SkillSharePublishedLink,
  skillShareDialogHasDescription
} from './SkillShareReviewContent'
import { lookUpSkillShareInstall } from './skill-share-package-selection'
import { derivedBundleName } from './skill-bundle-name'
import { appStoreActions } from '@/store/actions'

type SkillShareDialogProps = {
  skills?: DiscoveredSkill[]
  skill?: DiscoveredSkill | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

function operationError(status: string): string {
  return status === 'reconnect-required'
    ? translate(
        'auto.components.skills.SkillShareDialog.reconnect',
        'Reconnect your Orca account before sharing.'
      )
    : translate(
        'auto.components.skills.SkillShareDialog.unconfigured',
        'Connect an Orca Cloud account before sharing.'
      )
}

// Why: IPC wraps the main-process message, so match it as a substring.
function nameTakenError(cause: unknown, name: string): string | null {
  return String(cause).includes(SKILL_SHARE_NAME_TAKEN_ERROR)
    ? translate(
        'auto.components.skills.SkillShareDialog.nameTaken',
        'The skill name “{{name}}” is already in use. Rename your skill to share it.',
        { name }
      )
    : null
}

function blockedByTeamError(cause: unknown): string | null {
  return String(cause).includes('Skill sharing is turned off by your team.')
    ? translate('settings.shareSkills.teamDisabled', 'Skill sharing is turned off by your team.')
    : null
}

export function SkillShareDialog({
  skills,
  skill,
  open,
  onOpenChange
}: SkillShareDialogProps): React.JSX.Element {
  const t = useTranslate()
  const selectedSkills = useMemo(() => skills ?? (skill ? [skill] : []), [skill, skills])
  const [preview, setPreview] = useState<SkillSharePreview | null>(null)
  // Publishing requires a Cloud account; this dialog needs presence, not publisher identity.
  const [hasCloudAccount, setHasCloudAccount] = useState(false)
  const [releaseNotes, setReleaseNotes] = useState('')
  const [progress, setProgress] = useState<SkillShareProgress | null>(null)
  const [shareUrl, setShareUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [publishingNewVersion, setPublishingNewVersion] = useState(false)
  const generation = useRef(0)
  const publishingRef = useRef(false)
  const cancellationRequested = useRef(false)
  /** Raised to prepare again while the dialog stays open. */
  const [preparation, setPreparation] = useState(0)
  const installUndecided = useRef(false)
  const keepReleaseNotes = useRef(false)
  const publishButtonRef = useRef<HTMLButtonElement>(null)
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget

  useEffect(() => {
    if (!open || selectedSkills.length === 0) {
      return
    }
    const current = ++generation.current
    let disposed = false
    let retainedPreparationId: string | null = null
    setPreview(null)
    if (!keepReleaseNotes.current) {
      setReleaseNotes('')
    }
    keepReleaseNotes.current = false
    setShareUrl(null)
    setProgress(null)
    setError(null)
    setPublishingNewVersion(false)
    setPreparing(true)
    const bundleName = derivedBundleName(selectedSkills)
    void (async () => {
      const { install: managedInstall, undecided } = await lookUpSkillShareInstall(selectedSkills)
      if (disposed) {
        return null
      }
      installUndecided.current = undecided
      const nextPreview = await window.api.skills.prepareShare({
        skillIds: selectedSkills.map((skill) => skill.id),
        // Only these folders' roots may start a stopped WSL distro.
        skillDirectories: selectedSkills.map((skill) => skill.directoryPath),
        bundleName,
        ...(managedInstall ? { packageId: managedInstall.packageId } : {})
      })
      retainedPreparationId = nextPreview.preparationId
      const auth = await window.api.orcaProfiles.authStatus()
      return { nextPreview, auth, managedInstall }
    })()
      .then(async (prepared) => {
        if (!prepared) {
          return
        }
        const { nextPreview, auth, managedInstall } = prepared
        if (disposed || generation.current !== current) {
          await window.api.skills.releaseShare(nextPreview.preparationId)
          return
        }
        retainedPreparationId = nextPreview.preparationId
        setPreview(nextPreview)
        setPublishingNewVersion(managedInstall !== null)
        const cloud = auth.cloud
        setHasCloudAccount(Boolean(cloud?.displayName || cloud?.email))
      })
      .catch(async (cause) => {
        const preparationId = retainedPreparationId
        retainedPreparationId = null
        if (preparationId) {
          await window.api.skills.releaseShare(preparationId).catch((releaseCause) => {
            console.warn('[skills] failed preparation cleanup:', releaseCause)
          })
        }
        console.warn('[skills] share preparation failed:', cause)
        if (generation.current === current) {
          setError(
            nameTakenError(cause, bundleName) ??
              translate(
                'auto.components.skills.SkillShareDialog.prepareFailed',
                'Could not prepare this skill for sharing.'
              )
          )
        }
      })
      .finally(() => {
        if (!disposed && generation.current === current) {
          setPreparing(false)
        }
      })
    return () => {
      disposed = true
      if (generation.current === current) {
        generation.current += 1
      }
      if (retainedPreparationId) {
        const preparationId = retainedPreparationId
        retainedPreparationId = null
        void window.api.skills.releaseShare(preparationId).catch((cause) => {
          console.warn('[skills] share preparation cleanup failed:', cause)
        })
      }
    }
  }, [open, preparation, selectedSkills])

  useEffect(() => {
    if (!preview) {
      return
    }
    return window.api.skills.onShareProgress((next) => {
      if (next.preparationId === preview.preparationId) {
        setProgress(next)
      }
    })
  }, [preview])

  // Focus the primary action once preview loads so Enter can publish without filling another field.
  useEffect(() => {
    if (preview && !shareUrl) {
      publishButtonRef.current?.focus()
    }
  }, [preview, shareUrl])

  const close = async (): Promise<void> => {
    generation.current += 1
    onOpenChange(false)
    if (!preview || shareUrl) {
      return
    }
    await window.api.skills.releaseShare(preview.preparationId).catch((cause) => {
      console.warn('[skills] share preparation cleanup failed:', cause)
    })
  }

  const uploadCancelledText = t(
    'auto.components.skills.SkillShareDialog.publishCancelled',
    'Upload cancelled. The prepared copy is still available to retry.'
  )

  const publish = async (): Promise<void> => {
    if (!preview || publishingRef.current) {
      return
    }
    publishingRef.current = true
    setPublishing(true)
    cancellationRequested.current = false
    setError(null)
    try {
      // Its distro may have started since: show it as a new version instead of publishing a second skill.
      const turnedUp =
        installUndecided.current && (await lookUpSkillShareInstall(selectedSkills)).install
      // Main can only cancel an upload that has started.
      if (cancellationRequested.current) {
        setError(uploadCancelledText)
        return
      }
      if (turnedUp) {
        keepReleaseNotes.current = true
        setPreparation((count) => count + 1)
        return
      }
      const result = await window.api.skills.publishShare({
        preparationId: preview.preparationId,
        releaseNotes
      })
      if (result.status !== 'ok') {
        setError(operationError(result.status))
        return
      }
      setShareUrl(result.value.share.url)
    } catch (cause) {
      console.warn('[skills] publish failed:', cause)
      setError(
        cancellationRequested.current
          ? uploadCancelledText
          : (blockedByTeamError(cause) ??
              t(
                'auto.components.skills.SkillShareDialog.publishFailed',
                'Could not publish this skill. The prepared copy is still available to retry.'
              ))
      )
    } finally {
      publishingRef.current = false
      cancellationRequested.current = false
      setCancelling(false)
      setPublishing(false)
    }
  }

  const cancelPublish = async (): Promise<void> => {
    if (!preview || cancelling) {
      return
    }
    cancellationRequested.current = true
    setCancelling(true)
    try {
      await window.api.skills.cancelShare(preview.preparationId)
    } catch {
      cancellationRequested.current = false
      setCancelling(false)
      setError(
        t(
          'auto.components.skills.SkillShareDialog.cancelRequestFailed',
          'Orca could not send the cancellation request. The upload may still finish.'
        )
      )
    }
  }

  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () => !shareUrl && releaseNotes.trim() !== ''
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && !publishing && !publishingRef.current && void close()}
    >
      {/* Scroll review independently so progress, errors and publishing controls stay visible in short windows. */}
      <DialogContent
        className="grid max-h-[calc(100vh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl [&>*]:min-w-0"
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
        {...(skillShareDialogHasDescription(Boolean(shareUrl), publishingNewVersion)
          ? {}
          : { 'aria-describedby': undefined })}
      >
        <SkillShareDialogHeader
          published={Boolean(shareUrl)}
          publishingNewVersion={publishingNewVersion}
          skillCount={selectedSkills.length}
        />

        <div className="scrollbar-sleek -mx-1 min-h-0 overflow-y-auto px-1">
          {preparing ? (
            <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {t('auto.components.skills.SkillShareDialog.preparing', 'Preparing preview…')}
            </div>
          ) : preview && !shareUrl ? (
            <SkillSharePreparationReview
              preview={preview}
              hasCloudAccount={hasCloudAccount}
              releaseNotes={releaseNotes}
              publishingNewVersion={publishingNewVersion}
              readOnly={publishing}
              onReleaseNotesChange={setReleaseNotes}
              onSubmit={() => void publish()}
            />
          ) : shareUrl && preview ? (
            <SkillSharePublishedLink
              shareUrl={shareUrl}
              packageDigest={preview.packageDigest}
              onManageLinks={() => {
                openSettingsTarget({ pane: 'share-skills', repoId: null })
                openSettingsPage()
                void close()
              }}
            />
          ) : null}
        </div>

        <div className="space-y-3">
          {publishing ? <SkillSharePublishProgress progress={progress} /> : null}
          {error ? (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => void close()}
              disabled={publishing}
            >
              {shareUrl
                ? t('auto.components.skills.SkillShareDialog.3af85f6add', 'Done')
                : t('auto.components.skills.SkillShareDialog.30985d4fc0', 'Cancel')}
            </Button>
            {!shareUrl ? (
              publishing ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={cancelling}
                  onClick={() => void cancelPublish()}
                >
                  {cancelling
                    ? t('auto.components.skills.SkillShareDialog.e9d652ae3d', 'Cancelling…')
                    : t('auto.components.skills.SkillShareDialog.3a51d0f34f', 'Cancel upload')}
                </Button>
              ) : (
                <Button
                  ref={publishButtonRef}
                  type="button"
                  disabled={!preview || preparing}
                  onKeyDown={ignoreHeldKey(undefined)}
                  onClick={() => void publish()}
                >
                  <Share2 className="size-4" />
                  {publishingNewVersion
                    ? t('auto.components.skills.SkillShareDialog.7aa4ba0dba', 'Publish new version')
                    : selectedSkills.length > 1
                      ? t('auto.components.skills.SkillShareDialog.publishBundle', 'Publish bundle')
                      : t('auto.components.skills.SkillShareDialog.0f07fa2a79', 'Publish skill')}
                </Button>
              )
            ) : null}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}
