// @protected-copy: skill install trust review.
import type { ReactNode } from 'react'
import { AlertTriangle, Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type {
  SkillInstallPreview,
  SkillInstallResult
} from '../../../../../shared/skills/installation/skill-install-contract'
import { SkillPackageChecklist } from './SkillPackageChecklist'
import { checklistItemsFromVersion } from './skill-package-checklist-items'
import { SkillInstallRiskNotice } from './SkillInstallRiskNotice'
import type { SkillInstallRiskSummary } from './skill-package-install-risk'
import { skillInstallResultLabel } from './skill-install-result-label'
import type { ResolvedSkillShare } from '../sharing/skill-share-version-summary'
import { useTranslate } from '@/i18n/use-translate'

/** Submit stays in the footer; Enter in this field still submits its form. */
export function SkillShareLinkInputForm({
  error,
  link,
  onLinkChange,
  onSubmit
}: {
  error: string | null
  link: string
  onLinkChange: (link: string) => void
  onSubmit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <Label htmlFor="skill-share-link">
        {t('auto.components.skills.SkillInstallReviewContent.93eb0fe8c7', 'Orca skill link')}
      </Label>
      <Input
        id="skill-share-link"
        aria-invalid={!!error}
        aria-describedby={error ? 'skill-link-error' : undefined}
        value={link}
        onChange={(event) => onLinkChange(event.target.value)}
        placeholder={t(
          'auto.components.skills.SkillInstallReviewContent.66cff7a804',
          'https://app.orca.dev/skills/share/…'
        )}
        className="font-mono text-xs"
        autoFocus
      />
      {error ? (
        <p id="skill-link-error" role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.skills.install.linkHint',
          'Opening a link never installs anything — you review it first.'
        )}
      </p>
    </form>
  )
}

export function SkillInstallOutcome({ result }: { result: SkillInstallResult }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-3">
      <div
        className="flex items-center gap-3 rounded-md border border-border p-3"
        role="status"
        aria-live="polite"
      >
        <div className="flex size-8 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
          {result.status === 'failed' || result.status === 'cancelled' ? (
            <AlertTriangle className="size-4" />
          ) : (
            <Check className="size-4" />
          )}
        </div>
        <div>
          <p className="text-sm font-medium">{skillInstallResultLabel(result, t)}</p>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.skills.SkillInstallReviewContent.placementsChecked',
              '{{count}} placements checked.',
              { count: result.placements.length, defaultValue_one: '{{count}} placement checked.' }
            )}
          </p>
        </div>
      </div>
      {result.status === 'partial' ? (
        <div className="space-y-1 text-xs text-muted-foreground">
          {result.placements
            .filter((item) => item.status === 'failed' || item.status === 'skipped')
            .map((item) => (
              <p key={`${item.provider}:${item.path}`}>
                {item.provider}: {item.errorCategory || item.status}
              </p>
            ))}
        </div>
      ) : null}
      {result.failure ? (
        <p className="text-xs text-muted-foreground">
          {result.failure.code}
          {result.failure.retryable
            ? t(
                'auto.components.skills.SkillInstallReviewContent.66270286ac',
                '· You can retry safely.'
              )
            : ''}
        </p>
      ) : null}
    </div>
  )
}

export function SkillInstallReview({
  preview,
  destinationPreview,
  result,
  busy,
  hostBlocked,
  riskSummary,
  onDiscard,
  children
}: {
  preview: ResolvedSkillShare
  destinationPreview: SkillInstallPreview | null
  result: SkillInstallResult | null
  busy: boolean
  /** The chosen WSL host can't take an install now. */
  hostBlocked: boolean
  riskSummary: SkillInstallRiskSummary
  onDiscard: () => void
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const version = preview.version
  const hasConflict =
    result?.status === 'conflict' ||
    (destinationPreview &&
      ['modified', 'unowned', 'external-link', 'name-collision'].includes(
        destinationPreview.currentState
      ))
  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-xl border border-border/70 bg-card/40 p-3.5">
        <SkillPackageChecklist
          items={checklistItemsFromVersion(version)}
          selectedIds={null}
          busy={busy}
        />
        {version.releaseNotes.trim() ? (
          <p className="break-words whitespace-pre-wrap rounded-lg border border-border/40 bg-muted/40 p-3 text-xs leading-5 text-muted-foreground">
            <span className="font-semibold text-foreground">
              {t('auto.components.skills.SkillInstallReviewContent.releaseNotes', 'Release notes:')}
            </span>{' '}
            {version.releaseNotes}
          </p>
        ) : null}
        <SkillInstallRiskNotice summary={riskSummary} />
      </div>

      <div className="space-y-3 rounded-xl border border-border/70 bg-card/40 p-3.5">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t(
            'auto.components.skills.SkillInstallReviewContent.targetHeader',
            'Installation Target'
          )}
        </div>
        {children}
      </div>

      {hasConflict ? (
        <section
          className="space-y-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3.5"
          role="alert"
        >
          <div className="flex items-center gap-2 text-sm font-medium text-destructive">
            <AlertTriangle className="size-4 shrink-0" />{' '}
            {t(
              'auto.components.skills.SkillInstallReviewContent.651b7d8a57',
              'Local copy needs a decision'
            )}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            {t('auto.components.skills.SkillInstallReviewContent.2a31912f14', 'Orca found')}{' '}
            {result?.conflict?.kind ||
              destinationPreview?.currentState ||
              t('auto.components.skills.SkillInstallReviewContent.37d990b94c', 'changed')}{' '}
            {t(
              'auto.components.skills.SkillInstallReviewContent.a5675fb371',
              'content and left it untouched. Keep it, or explicitly discard and replace it with this version.'
            )}
          </p>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={busy || hostBlocked}
            onClick={onDiscard}
          >
            {t(
              'auto.components.skills.SkillInstallReviewContent.89e2601162',
              'Discard and replace'
            )}
          </Button>
        </section>
      ) : null}
    </div>
  )
}
