import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  SKILL_SHARE_NAME_TAKEN_ERROR,
  type SkillSharePreview,
  type SkillShareProgress
} from '../../../../../shared/skills/sharing/skill-sharing-contract'
import type { ManagedSkillInstall } from '../../../../../shared/skills/installation/skill-install-contract'
import type { DiscoveredSkill } from '../../../../../shared/skills/discovery/skills'
import {
  SkillShareDialogHeader,
  SkillSharePreparationReview,
  SkillSharePublishProgress,
  SkillSharePublishedLink,
  skillShareDialogHasDescription
} from './SkillShareReviewContent'
import { matchingManagedSkillShareInstall } from './skill-share-package-selection'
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
  const cancellationRequested = useRef(false)
  const publishButtonRef = useRef<HTMLButtonElement>(null)
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget

  const resetTransientState = (): void => {
    cancellationRequested.current = false
    setPreview(null)
    setHasCloudAccount(false)
    setReleaseNotes('')
    setProgress(null)
    setShareUrl(null)
    setError(null)
    setPreparing(false)
    setPublishing(false)
    setCancelling(false)
    setPublishingNewVersion(false)
  }

  useEffect(() => {
    if (!open || selectedSkills.length === 0) {
      resetTransientState()
      return
    }
    const current = ++generation.current
    let disposed = false
    let retainedPreparationId: string | null = null
    const isStale = (): boolean => disposed || generation.current !== current
    resetTransientState()
    setPreparing(true)
    const bundleName = derivedBundleName(selectedSkills)
    void (async () => {
      let managedInstall: ManagedSkillInstall | null = null
      try {
        const operation = await window.api.skills.listManagedInstalls()
        if (operation.status === 'ok') {
          managedInstall = matchingManagedSkillShareInstall(selectedSkills, operation.value)
        }
      } catch (cause) {
        console.warn('[skills] managed install lookup failed during share:', cause)
      }
      if (isStale()) {
        return null
      }
      const nextPreview = await window.api.skills.prepareShare({
        skillIds: selectedSkills.map((skill) => skill.id),
        // Only these folders' roots may start a stopped WSL distro.
        skillDirectories: selectedSkills.map((skill) => skill.directoryPath),
        bundleName,
        ...(managedInstall ? { packageId: managedInstall.packageId } : {})
      })
      if (isStale()) {
        await window.api.skills.releaseShare(nextPreview.preparationId).catch((releaseCause) => {
          console.warn('[skills] share preparation cleanup failed:', releaseCause)
        })
        return null
      }
      retainedPreparationId = nextPreview.preparationId
      const auth = await window.api.orcaProfiles.authStatus()
      if (isStale()) {
        retainedPreparationId = null
        await window.api.skills.releaseShare(nextPreview.preparationId).catch((releaseCause) => {
          console.warn('[skills] share preparation cleanup failed:', releaseCause)
        })
        return null
      }
      return { nextPreview, auth, managedInstall }
    })()
      .then(async (prepared) => {
        if (!prepared) {
          return
        }
        const { nextPreview, auth, managedInstall } = prepared
        if (isStale()) {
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
        if (!isStale()) {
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
        if (!isStale()) {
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
  }, [open, selectedSkills])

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
    const preparationId = !shareUrl ? preview?.preparationId : null
    resetTransientState()
    onOpenChange(false)
    if (!preparationId) {
      return
    }
    await window.api.skills.releaseShare(preparationId).catch((cause) => {
      console.warn('[skills] share preparation cleanup failed:', cause)
    })
  }

  const publish = async (): Promise<void> => {
    if (!preview) {
      return
    }
    setPublishing(true)
    cancellationRequested.current = false
    setError(null)
    try {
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
          ? t(
              'auto.components.skills.SkillShareDialog.publishCancelled',
              'Upload cancelled. The prepared copy is still available to retry.'
            )
          : (blockedByTeamError(cause) ??
              t(
                'auto.components.skills.SkillShareDialog.publishFailed',
                'Could not publish this skill. The prepared copy is still available to retry.'
              ))
      )
    } finally {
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

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !publishing && void close()}>
      {/* Scroll review independently so progress, errors and publishing controls stay visible in short windows. */}
      <DialogContent
        className="grid max-h-[calc(100vh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl [&>*]:min-w-0"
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
