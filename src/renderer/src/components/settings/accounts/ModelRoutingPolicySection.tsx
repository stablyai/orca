import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useState } from 'react'
import { Button } from '../../ui/button'
import { ModelRoutingCandidateEditor } from './ModelRoutingCandidateEditor'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { useServerSettingValue, type HostSettingsReply } from '../host-scope/use-host-setting'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting
} from '../../../../../shared/settings/host-owned-settings'
import {
  DEFAULT_MODEL_ROUTING_POLICY,
  ROUTING_TASKS,
  ROUTING_TASK_LABELS,
  ModelRoutingPolicySchema,
  type ModelRoutingPolicy,
  type RoutingCandidate,
  isRoutingTask
} from '../../../../../shared/agent-accounts/model-routing-policy'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'

const readPolicy = (settings: HostSettingsReply) =>
  hostAcceptsSettingWrite(settings, 'modelRoutingPolicy')
    ? {
        policy: readHostOwnedSetting(settings, 'modelRoutingPolicy'),
        decisions: readHostOwnedSetting(settings, 'modelRoutingDecisions')
      }
    : undefined

export function ModelRoutingPolicySection({
  model,
  environmentId
}: {
  model: AccountsPaneSectionModel
  environmentId: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const remote = useServerSettingValue({
    environmentId,
    read: readPolicy,
    updateFailedMessage: t('accounts.modelRouting.saveFailed', 'Could not save model policy')
  })
  if (environmentId && remote.setting.state !== 'ready') {
    return null
  }
  const policy =
    (environmentId && remote.setting.state === 'ready'
      ? remote.setting.value.policy
      : model.settings.modelRoutingPolicy) ?? DEFAULT_MODEL_ROUTING_POLICY
  const decisions =
    environmentId && remote.setting.state === 'ready'
      ? remote.setting.value.decisions
      : model.settings.modelRoutingDecisions
  return (
    <div className="space-y-3">
      <ModelRoutingPolicyEditor
        key={JSON.stringify(policy)}
        policy={policy}
        save={async (next) => {
          await (environmentId
            ? remote.update(
                { modelRoutingPolicy: next },
                { policy: next, decisions: decisions ?? [] }
              )
            : model.updateSettingsOrThrow({ modelRoutingPolicy: next }))
        }}
      />
      {decisions?.length ? (
        <details className="rounded-lg border border-border p-3 text-xs">
          <summary>{t('accounts.modelRouting.history', 'Recent selection checks')}</summary>
          <div className="mt-3 space-y-3">
            {decisions.slice(0, 20).map((entry) => (
              <div key={entry.id} className="break-words">
                <p>
                  {new Date(entry.at).toLocaleString(locale)} · {entry.provider} · {entry.task} ·{' '}
                  {entry.model ?? t('accounts.modelRouting.held', 'Held')}
                </p>
                <p className="text-muted-foreground">{entry.reason}</p>
                <p className="text-muted-foreground">{entry.sessionId}</p>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  )
}

export function ModelRoutingPolicyEditor({
  policy,
  save
}: {
  policy: ModelRoutingPolicy
  save: (policy: ModelRoutingPolicy) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(policy)
  const previous = policy.previous
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const changeCandidate = (index: number, change: Partial<RoutingCandidate>) =>
    setDraft((value) => ({
      ...value,
      candidates: value.candidates.map((candidate, i) =>
        i === index ? { ...candidate, ...change } : candidate
      )
    }))
  const submit = async (next: ModelRoutingPolicy) => {
    if (!ModelRoutingPolicySchema.safeParse(next).success) {
      setError(
        t(
          'accounts.modelRouting.invalid',
          'Each model needs an ID, positive relative cost, and validation evidence.'
        )
      )
      return
    }
    setBusy(true)
    setError('')
    try {
      const { previous: _previous, ...prior } = policy
      await save({ ...next, previous: prior })
    } catch {
      setError(t('accounts.modelRouting.saveFailed', 'Could not save model policy'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      className="space-y-3 rounded-lg border border-border p-3"
      aria-label={t('accounts.modelRouting.title', 'Model routing')}
    >
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="model-routing-enabled">
          {t('accounts.modelRouting.title', 'Model routing')}
        </Label>
        <Switch
          id="model-routing-enabled"
          checked={draft.enabled}
          disabled={busy}
          onCheckedChange={(enabled) => setDraft({ ...draft, enabled })}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'accounts.modelRouting.description',
          'Quality comes first. High-stakes work waits for its best approved model. Routine and mechanical work choose the lowest cost that meets their quality floor. Existing model pins stay pinned. Changes apply to future messages.'
        )}
      </p>
      <Label>{t('accounts.modelRouting.default', 'Default task for new automatic chats')}</Label>
      <Select
        value={draft.defaultTask}
        disabled={busy}
        onValueChange={(value) => {
          if (isRoutingTask(value)) {
            setDraft({ ...draft, defaultTask: value })
          }
        }}
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ROUTING_TASKS.map((task) => (
            <SelectItem key={task} value={task}>
              {ROUTING_TASK_LABELS[task]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        {t(
          'accounts.modelRouting.approval',
          'Add exact model IDs after testing them on representative tasks. Discovery alone never approves a model. Costs are relative usage units for your plan, not assumed API prices. Change Task policy in a chat to opt in or escalate.'
        )}
      </p>
      {draft.candidates.map((candidate, index) => (
        <ModelRoutingCandidateEditor
          key={candidate.id}
          candidate={candidate}
          busy={busy}
          change={(patch) => changeCandidate(index, patch)}
          remove={() =>
            setDraft({ ...draft, candidates: draft.candidates.filter((_, i) => i !== index) })
          }
        />
      ))}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() =>
            setDraft({
              ...draft,
              candidates: [
                ...draft.candidates,
                {
                  id: createNonSecureContextUuid(),
                  provider: 'codex',
                  model: '',
                  quality: 3,
                  relativeCost: 1,
                  evidence: '',
                  approved: false
                }
              ]
            })
          }
        >
          {t('accounts.modelRouting.add', 'Add candidate')}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void submit(draft)}>
          {t('common.save', 'Save')}
        </Button>
        {previous && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setDraft(previous)
              void submit(previous)
            }}
          >
            {t('accounts.modelRouting.rollback', 'Restore previous policy')}
          </Button>
        )}
      </div>
    </section>
  )
}
