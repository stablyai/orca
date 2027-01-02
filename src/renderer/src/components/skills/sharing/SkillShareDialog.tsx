import { useEffect, useMemo, useRef } from 'react'
import { Loader2, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ignoreHeldKey } from '@/components/ui/held-key-guard'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useTranslate } from '@/i18n/use-translate'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'
import {
  SkillShareDialogHeader,
  SkillSharePreparationReview,
  SkillSharePublishProgress,
  SkillSharePublishedLink,
  skillShareDialogHasDescription
} from './SkillShareReviewContent'
import { useSkillSharePublishing } from './use-skill-share-publishing'
import { appStoreActions } from '@/store/actions'

type SkillShareDialogProps = {
  skills?: DiscoveredSkill[]
  skill?: DiscoveredSkill | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function SkillShareDialog({
  skills,
  skill,
  open,
  onOpenChange
}: SkillShareDialogProps): React.JSX.Element {
  const t = useTranslate()
  const selectedSkills = useMemo(() => skills ?? (skill ? [skill] : []), [skill, skills])
  const {
    preview,
    hasCloudAccount,
    releaseNotes,
    setReleaseNotes,
    progress,
    shareUrl,
    error,
    preparing,
    publishing,
    cancelling,
    publishingNewVersion,
    publish,
    cancelPublish,
    close,
    closeUnlessPublishing
  } = useSkillSharePublishing({ selectedSkills, open, onOpenChange })
  const publishButtonRef = useRef<HTMLButtonElement>(null)
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget

  // Focus the primary action once preview loads so Enter can publish without filling another field.
  useEffect(() => {
    if (preview && !shareUrl) {
      publishButtonRef.current?.focus()
    }
  }, [preview, shareUrl])

  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () => !shareUrl && releaseNotes.trim() !== ''
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          closeUnlessPublishing()
        }
      }}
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
