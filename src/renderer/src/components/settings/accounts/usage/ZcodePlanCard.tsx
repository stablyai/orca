import { useTranslate } from '@/i18n/use-translate'
import type { ZcodePlanSite } from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { formatRateLimitUserFacingError } from '#shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { UnsealedCredentialNotice } from '@/components/provider-accounts/UnsealedCredentialNotice'
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountUsageDetails, AccountUsageSummary } from '../account-card-usage'
import { AccountRowMoreMenu } from '../account-row-more-menu'
import {
  usageCredentialSealedElsewhere,
  usageCredentialUnreadableNotice,
  type UsageCredentialHost
} from './usage-credential-host'
import { zcodePlanSiteShortLabel, type ZcodeDisplayPlan } from './zcode-plan-usage-windows'
import { ZcodePlanForm } from './ZcodePlanForm'

export function ZcodePlanCard({
  plan,
  isPrimary,
  editing,
  busy,
  selecting,
  credentialEditable,
  supportsMultiPlan,
  siteEditable,
  detailsUnavailable,
  host,
  hostNamed,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onRemove,
  onSelect,
  onDraftChange
}: {
  plan: ZcodeDisplayPlan
  isPrimary: boolean
  editing: boolean
  busy: boolean
  selecting: boolean
  credentialEditable: boolean
  supportsMultiPlan: boolean
  siteEditable: boolean
  detailsUnavailable: boolean
  host: UsageCredentialHost
  hostNamed: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onSaveEdit: (values: { label: string; site: ZcodePlanSite; apiKey?: string }) => Promise<boolean>
  onRemove: () => void
  onSelect: () => void
  onDraftChange: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const sealedElsewhere = usageCredentialSealedElsewhere(host, plan.unreadable)
  const unreadableNotice = usageCredentialUnreadableNotice(host, plan.unreadable, t, hostNamed)
  const canEdit = credentialEditable && !sealedElsewhere
  // A cached 'ok' reading carries a nonempty error when its refresh started failing; still surface it.
  const usageError = plan.usage?.error ? formatRateLimitUserFacingError(plan.usage.error, t) : null
  const isFetchingInitial = plan.usage?.status === 'fetching' && !plan.usage.updatedAt
  const subtitle = [
    plan.site ? zcodePlanSiteShortLabel(plan.site, t) : null,
    plan.usage?.planType
      ? t('auto.components.settings.ZcodePlanAccountsSection.planLevel', 'Plan: {{value0}}', {
          value0: plan.usage.planType
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')

  const detail = (
    <div className="space-y-0.5">
      {subtitle ? <div>{subtitle}</div> : null}
      {unreadableNotice ? <div>{unreadableNotice}</div> : null}
      {usageError ? <div>{usageError}</div> : null}
    </div>
  )

  return (
    <div data-zcode-plan-card={plan.id} className="min-w-0">
      <AccountCard
        accountId={plan.id}
        title={plan.label}
        label={plan.label}
        active={isPrimary}
        editing={editing}
        problem={usageError ? { lines: [usageError] } : null}
        tags={
          !detailsUnavailable && plan.unreadable ? (
            <AccountCardTag>
              {t('auto.components.settings.ZcodePlanAccountsSection.unreadableBadge', 'Unreadable')}
            </AccountCardTag>
          ) : undefined
        }
        detail={subtitle || unreadableNotice || usageError ? detail : undefined}
        info={plan.usage ? <AccountUsageDetails limits={plan.usage} /> : undefined}
        usage={<AccountUsageSummary limits={plan.usage} refreshing={isFetchingInitial} />}
        onSelect={credentialEditable && !isPrimary ? onSelect : undefined}
        selecting={selecting}
        selectDisabled={busy || !canEdit}
        action={
          credentialEditable && !editing ? (
            <AccountRowMoreMenu
              accountLabel={plan.label}
              rename={{
                label: t('auto.components.settings.ZcodePlanAccountsSection.editPlan', 'Edit'),
                disabled: busy || !canEdit,
                pending: false,
                onRename: onStartEdit
              }}
              remove={{
                label: t('auto.components.settings.ZcodePlanAccountsSection.removePlan', 'Remove'),
                disabled: busy,
                onRemove
              }}
            />
          ) : undefined
        }
      />

      {!detailsUnavailable ? (
        <UnsealedCredentialNotice protection={plan.protection} credentialName={plan.label} />
      ) : null}

      {editing ? (
        <div className="pb-2">
          <ZcodePlanForm
            key={plan.id}
            mode="edit"
            idPrefix={`zcode-plan-edit-${plan.id}`}
            initialLabel={plan.label}
            initialSite={plan.site ?? 'zai'}
            defaultLabelPlaceholder={plan.label}
            busy={busy}
            disabled={!canEdit}
            labelDisabled={!supportsMultiPlan}
            siteDisabled={!supportsMultiPlan && !siteEditable}
            separateSiteAndKey={!supportsMultiPlan}
            host={host}
            hostNamed={hostNamed}
            onSubmit={onSaveEdit}
            onCancel={onCancelEdit}
            onDraftChange={onDraftChange}
          />
        </div>
      ) : null}
    </div>
  )
}
