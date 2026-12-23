import { type ReactNode, useId } from 'react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type {
  CommitMessageModel,
  ThinkingLevel
} from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import {
  EXTERNAL_PERMISSION_REVIEWER_POLICY_MAX_CHARS,
  type ExternalPermissionReviewerScope,
  type ExternalPermissionReviewerSettings
} from '../../../../../../shared/settings/external-permission-reviewer-settings'

const DEFAULT_OPTION_VALUE = '__default__'

function ReviewerSelectRow({
  labelId,
  label,
  description,
  value,
  disabled,
  triggerClassName,
  onOpenChange,
  onValueChange,
  children
}: {
  labelId: string
  label: string
  description: string
  value: string
  disabled: boolean
  triggerClassName: string
  onOpenChange?: (open: boolean) => void
  onValueChange: (value: string) => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <div data-settings-row="" className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 id={labelId} className="text-sm font-semibold">
            {label}
          </h3>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <Select
          value={value}
          disabled={disabled}
          onOpenChange={onOpenChange}
          onValueChange={onValueChange}
        >
          <SelectTrigger size="sm" aria-labelledby={labelId} className={triggerClassName}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            {children}
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

export function ExternalPermissionReviewerFields({
  catalog,
  current,
  selectedAgentId,
  models,
  autoModelLabel,
  thinkingLevels,
  disabled,
  displayedPolicy,
  onPolicyDraftChange,
  onPolicyCommit,
  onDiscoverModels,
  onSave
}: {
  catalog: readonly { id: TuiAgent; label: string }[]
  current: ExternalPermissionReviewerSettings
  selectedAgentId: string
  models: readonly CommitMessageModel[]
  autoModelLabel?: string
  thinkingLevels: readonly ThinkingLevel[]
  disabled: boolean
  displayedPolicy: string
  onPolicyDraftChange: (value: string) => void
  onPolicyCommit: () => void
  onDiscoverModels: (agentId: string) => void
  onSave: (patch: Partial<ExternalPermissionReviewerSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const agentLabelId = useId()
  const scopeLabelId = useId()
  const modelLabelId = useId()
  const thinkingLabelId = useId()
  const policyId = useId()

  const selectedModelValue = current.model || DEFAULT_OPTION_VALUE
  const selectedThinkingValue = current.thinkingLevel || DEFAULT_OPTION_VALUE

  return (
    <>
      <ReviewerSelectRow
        labelId={agentLabelId}
        label={t('settings.agents.permissionReviewer.agentLabel', 'Reviewer agent')}
        description={t(
          'settings.agents.permissionReviewer.agentDescription',
          'Runs strictly tool-free on this host to approve, deny, or escalate prompts.'
        )}
        value={selectedAgentId}
        disabled={disabled}
        triggerClassName="w-52 max-w-full"
        onValueChange={(agentId) => {
          onSave({ agentId, model: '', thinkingLevel: '' })
          onDiscoverModels(agentId)
        }}
      >
        {catalog.map((agent) => (
          <SelectItem key={agent.id} value={agent.id}>
            <span className="inline-flex min-w-0 items-center gap-2">
              <span className="inline-flex size-4 shrink-0 items-center justify-center">
                <AgentVariantIcon agent={agent.id} size={14} />
              </span>
              <span className="truncate">{agent.label}</span>
            </span>
          </SelectItem>
        ))}
        {!catalog.some((entry) => entry.id === selectedAgentId) && isTuiAgent(selectedAgentId) ? (
          <SelectItem value={selectedAgentId}>{selectedAgentId}</SelectItem>
        ) : null}
      </ReviewerSelectRow>
      <ReviewerSelectRow
        labelId={scopeLabelId}
        label={t('settings.agents.permissionReviewer.scopeLabel', 'When to review')}
        description={t(
          'settings.agents.permissionReviewer.scopeDescription',
          'Cover agents without native Auto mode, or also review Auto default-fallback escalations.'
        )}
        value={current.scope}
        disabled={disabled}
        triggerClassName="w-auto min-w-60 max-w-full"
        onValueChange={(next) => {
          if (next === 'missing-auto' || next === 'auto-and-fallback') {
            const scope: ExternalPermissionReviewerScope = next
            onSave({ scope })
          }
        }}
      >
        <SelectItem value="missing-auto">
          {t('settings.agents.permissionReviewer.scopeMissingAuto', 'Agents without native Auto')}
        </SelectItem>
        <SelectItem value="auto-and-fallback">
          {t(
            'settings.agents.permissionReviewer.scopeAutoAndFallback',
            'Missing Auto + Auto fallbacks'
          )}
        </SelectItem>
      </ReviewerSelectRow>
      <ReviewerSelectRow
        labelId={modelLabelId}
        label={t('settings.agents.permissionReviewer.modelLabel', 'Reviewer model (optional)')}
        description={t(
          'settings.agents.permissionReviewer.modelDescription',
          'Leave on Auto to pick a fast, low-cost model from the reviewer agent’s catalog.'
        )}
        value={selectedModelValue}
        disabled={disabled}
        triggerClassName="w-auto min-w-52 max-w-full"
        onOpenChange={(open) => {
          if (open) {
            onDiscoverModels(selectedAgentId)
          }
        }}
        onValueChange={(next) =>
          onSave({ model: next === DEFAULT_OPTION_VALUE ? '' : next, thinkingLevel: '' })
        }
      >
        <SelectItem value={DEFAULT_OPTION_VALUE}>
          {autoModelLabel
            ? t('settings.agents.permissionReviewer.modelAutoResolved', 'Auto ({{model}})', {
                model: autoModelLabel
              })
            : t('settings.agents.permissionReviewer.modelPlaceholder', 'Default')}
        </SelectItem>
        {models.map((model) => (
          <SelectItem key={model.id} value={model.id}>
            {model.label}
          </SelectItem>
        ))}
        {current.model && !models.some((entry) => entry.id === current.model) ? (
          <SelectItem value={current.model}>{current.model}</SelectItem>
        ) : null}
      </ReviewerSelectRow>
      {thinkingLevels.length > 0 ? (
        <ReviewerSelectRow
          labelId={thinkingLabelId}
          label={t(
            'settings.agents.permissionReviewer.thinkingLabel',
            'Reasoning effort (optional)'
          )}
          description={t(
            'settings.agents.permissionReviewer.thinkingDescription',
            'Defaults to Low so background permission checks stay fast.'
          )}
          value={selectedThinkingValue}
          disabled={disabled}
          triggerClassName="w-auto min-w-52 max-w-full"
          onValueChange={(next) =>
            onSave({ thinkingLevel: next === DEFAULT_OPTION_VALUE ? '' : next })
          }
        >
          <SelectItem value={DEFAULT_OPTION_VALUE}>
            {t('settings.agents.permissionReviewer.thinkingDefault', 'Default (Low)')}
          </SelectItem>
          {thinkingLevels.map((level) => (
            <SelectItem key={level.id} value={level.id}>
              {level.label}
            </SelectItem>
          ))}
          {current.thinkingLevel &&
          !thinkingLevels.some((entry) => entry.id === current.thinkingLevel) ? (
            <SelectItem value={current.thinkingLevel}>{current.thinkingLevel}</SelectItem>
          ) : null}
        </ReviewerSelectRow>
      ) : null}
      <div data-settings-row="" className="space-y-2 py-3">
        <div>
          <label htmlFor={policyId} className="text-sm font-semibold">
            {t('settings.agents.permissionReviewer.policyLabel', 'Review policy (optional)')}
          </label>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.agents.permissionReviewer.policyDescription',
              'Short guidance passed to the reviewer (e.g. tools to allow or destructive commands to deny).'
            )}
          </p>
        </div>
        <Textarea
          id={policyId}
          value={displayedPolicy}
          maxLength={EXTERNAL_PERMISSION_REVIEWER_POLICY_MAX_CHARS}
          disabled={disabled}
          rows={3}
          placeholder={t(
            'settings.agents.permissionReviewer.policyPlaceholder',
            'Allow routine git/gh reads, tests, and safe MCP tools; deny force pushes and destructive deletes.'
          )}
          onChange={(event) => onPolicyDraftChange(event.target.value)}
          onBlur={onPolicyCommit}
        />
      </div>
    </>
  )
}
