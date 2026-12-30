import { Button } from '@/components/ui/button'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  SkillSharePreview,
  SkillShareProgress
} from '#shared/skills/sharing/skill-sharing-contract'
import { SkillSharePackageSummary } from './SkillSharePackageSummary'
import { SkillShareReleaseNotesField } from './SkillShareReleaseNotesField'
import { shortDigest } from './skill-package-digest'
import { ShareLinkCopyRow } from './ShareLinkCopyRow'

/** Keep dialog description presence aligned with the header to satisfy Radix accessibility checks. */
export function skillShareDialogHasDescription(
  published: boolean,
  publishingNewVersion: boolean
): boolean {
  return !published && publishingNewVersion
}

export function SkillShareDialogHeader({
  published,
  publishingNewVersion,
  skillCount
}: {
  published: boolean
  publishingNewVersion: boolean
  skillCount: number
}): React.JSX.Element {
  const t = useTranslate()
  const bundle = skillCount > 1
  return (
    <DialogHeader>
      <DialogTitle>
        {published
          ? bundle
            ? t(
                'auto.components.skills.SkillShareReviewContent.bundleReady',
                'Skill bundle link ready'
              )
            : t('auto.components.skills.SkillShareDialog.ready', 'Skill link ready')
          : publishingNewVersion
            ? bundle
              ? t(
                  'auto.components.skills.SkillShareReviewContent.publishBundleVersion',
                  'Publish new skill bundle version'
                )
              : t(
                  'auto.components.skills.SkillShareReviewContent.2dca0b720b',
                  'Publish new skill version'
                )
            : bundle
              ? t(
                  'auto.components.skills.SkillShareReviewContent.shareBundle',
                  'Share skill bundle'
                )
              : t('auto.components.skills.SkillShareDialog.title', 'Share skill')}
      </DialogTitle>
      {/* Only repeat publishing needs extra explanation: it adds a version rather than replacing the previous one. */}
      {skillShareDialogHasDescription(published, publishingNewVersion) ? (
        <DialogDescription>
          {t(
            'auto.components.skills.share.newVersionDescriptionPlain',
            'Adds a new version to the existing link.'
          )}
        </DialogDescription>
      ) : null}
    </DialogHeader>
  )
}

function SkillShareAccessSummary({
  hasCloudAccount
}: {
  hasCloudAccount: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-xs leading-5 text-muted-foreground">
      {hasCloudAccount
        ? t(
            'auto.components.skills.share.accessSummaryPlain',
            'Unlisted link — anyone with it can install this.'
          )
        : t(
            'auto.components.skills.SkillShareReviewContent.c15d90c10b',
            'A connected Orca Cloud account is required.'
          )}
    </p>
  )
}

export function SkillSharePreparationReview({
  preview,
  hasCloudAccount,
  releaseNotes,
  publishingNewVersion,
  disabled = false,
  onReleaseNotesChange,
  onSubmit
}: {
  preview: SkillSharePreview
  hasCloudAccount: boolean
  releaseNotes: string
  publishingNewVersion: boolean
  disabled?: boolean
  onReleaseNotesChange: (notes: string) => void
  onSubmit: () => void
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      <SkillSharePackageSummary preview={preview} />
      <SkillShareAccessSummary hasCloudAccount={hasCloudAccount} />
      <SkillShareReleaseNotesField
        value={releaseNotes}
        newVersion={publishingNewVersion}
        disabled={disabled}
        onChange={onReleaseNotesChange}
        onSubmit={onSubmit}
      />
    </div>
  )
}

function publishingPhaseLabel(
  progress: SkillShareProgress | null,
  t: Translate = translate
): string {
  if (progress?.phase === 'publishing') {
    return t('auto.components.skills.SkillShareReviewContent.publishingLink', 'Publishing link…')
  }
  if (progress?.phase === 'finalizing') {
    return t(
      'auto.components.skills.SkillShareReviewContent.verifyingPackage',
      'Verifying package…'
    )
  }
  return t('auto.components.skills.SkillShareReviewContent.0142581727', 'Uploading…')
}

/** Keep upload progress beside the initiating button, outside the scrolling review. */
export function SkillSharePublishProgress({
  progress
}: {
  progress: SkillShareProgress | null
}): React.JSX.Element {
  const t = useTranslate()
  const settled = progress?.phase === 'finalizing' || progress?.phase === 'publishing'
  return (
    <section className="space-y-2" aria-live="polite">
      <div className="flex justify-between text-xs text-muted-foreground">
        <span id="skill-share-progress-label">{publishingPhaseLabel(progress, t)}</span>
        {settled ? <span>100%</span> : null}
      </div>
      {settled ? (
        <Progress aria-labelledby="skill-share-progress-label" value={100} />
      ) : (
        // Why: no mainSessionFetch transport reports upload progress, so uploading is indeterminate.
        <div
          role="progressbar"
          aria-labelledby="skill-share-progress-label"
          className="relative h-2 w-full overflow-hidden rounded-full bg-primary/20"
        >
          <div className="h-full w-2/5 animate-[skill-update-slide_1.35s_ease-in-out_infinite] rounded-full bg-primary motion-reduce:w-full motion-reduce:animate-none motion-reduce:opacity-40" />
        </div>
      )}
    </section>
  )
}

export function SkillSharePublishedLink({
  shareUrl,
  packageDigest,
  onManageLinks
}: {
  shareUrl: string
  packageDigest: string
  onManageLinks: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-3">
      <ShareLinkCopyRow url={shareUrl} />
      <p className="font-mono text-[11px] text-muted-foreground" title={packageDigest}>
        {t('auto.components.skills.SkillShareReviewContent.b3b1d4b911', 'SHA-256')}{' '}
        {shortDigest(packageDigest)}
      </p>
      <Button
        type="button"
        variant="link"
        className="h-auto p-0 text-xs font-normal text-muted-foreground"
        onClick={onManageLinks}
      >
        {t('auto.components.skills.share.manageLinks', 'Manage link')}
      </Button>
    </div>
  )
}
