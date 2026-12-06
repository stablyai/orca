import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  EndpointProfileActiveIds,
  EndpointProfileAgent,
  EndpointProfileSummary,
  EndpointProfileTestResult,
  EndpointProfileUpdateInput
} from '../../../../../../shared/endpoint-profiles/endpoint-profile-types'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { EndpointProfileAgentChecks } from './EndpointProfileAgentChecks'
import { EndpointProfileUseControls } from './EndpointProfileUseControls'
import { useEndpointProfileProtocolLabel } from './endpoint-profile-labels'

const MODEL_PREVIEW_COUNT = 4

export function EndpointProfileRow({
  profile,
  busy,
  editable,
  testResult,
  active,
  onSelect,
  onUpdate,
  onTest,
  onRemove
}: {
  profile: EndpointProfileSummary
  busy: boolean
  editable: boolean
  testResult: EndpointProfileTestResult | undefined
  active: EndpointProfileActiveIds | undefined
  onSelect: (agent: EndpointProfileAgent, id: string | null) => void
  onUpdate: (input: EndpointProfileUpdateInput) => Promise<boolean>
  onTest: () => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const protocolLabel = useEndpointProfileProtocolLabel()
  const [labelDraft, setLabelDraft] = useState(profile.label)
  const draftRef = useRef(labelDraft)
  const savedLabelRef = useRef(profile.label)
  const commitSeq = useRef(0)
  useEffect(() => {
    savedLabelRef.current = profile.label
  }, [profile.label])
  const requestedLabel = useRef(profile.label)
  const models = testResult?.ok ? testResult.models : (profile.models ?? [])

  const changeDraft = (value: string): void => {
    draftRef.current = value
    setLabelDraft(value)
  }

  const commitLabel = async (): Promise<void> => {
    const next = labelDraft.trim()
    const seq = ++commitSeq.current
    if (next === '') {
      changeDraft(profile.label)
    } else if (next !== requestedLabel.current) {
      // Compared with the last label asked for, so changing it back while a rename is in flight still sends.
      requestedLabel.current = next
      if (!(await onUpdate({ id: profile.id, label: next }))) {
        requestedLabel.current = savedLabelRef.current
        // Roll back only if this submission still owns the draft, and to the latest saved label.
        if (commitSeq.current === seq && draftRef.current === labelDraft) {
          changeDraft(savedLabelRef.current)
        }
      }
    }
  }

  return (
    <SearchableSetting
      forceVisible
      title={profile.label}
      description={profile.baseUrl}
      className="space-y-2.5 py-3"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <Input
              aria-label={t('accounts.endpointProfiles.label', 'Label')}
              value={labelDraft}
              maxLength={80}
              disabled={busy || !editable}
              onChange={(event) => changeDraft(event.target.value)}
              onBlur={() => void commitLabel()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.currentTarget.blur()
                }
              }}
              variant="name"
              className="min-w-0 max-w-sm flex-1"
            />
            <Badge variant="outline">{protocolLabel(profile.protocol)}</Badge>
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground" title={profile.baseUrl}>
            {profile.baseUrl}
          </p>
          <p className="text-xs text-muted-foreground">
            {profile.keyHint
              ? t('accounts.endpointProfiles.keyHint', 'API key {{hint}}', {
                  hint: profile.keyHint
                })
              : t('accounts.endpointProfiles.keySaved', 'API key saved')}
            {models.length > 0
              ? ` · ${t('accounts.endpointProfiles.modelCount', '{{count}} models', {
                  count: models.length
                })}`
              : ''}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" size="xs" disabled={busy || !editable} onClick={onTest}>
            {busy ? <Loader2 className="size-3 animate-spin" /> : null}
            {t('accounts.endpointProfiles.test', 'Test')}
          </Button>
          <Button variant="ghost" size="xs" disabled={busy || !editable} onClick={onRemove}>
            {t('accounts.endpointProfiles.remove', 'Remove')}
          </Button>
        </div>
      </div>
      <EndpointProfileAgentChecks
        value={profile.agents}
        disabled={busy || !editable}
        onChange={(agents) => void onUpdate({ id: profile.id, agents })}
      />
      <EndpointProfileUseControls
        profile={profile}
        active={active}
        disabled={busy || !editable}
        onSelect={onSelect}
        onUpdate={onUpdate}
      />
      {testResult ? (
        testResult.ok ? (
          <p className="text-xs text-muted-foreground">
            {t('accounts.endpointProfiles.testOk', 'Reachable. Models: {{models}}', {
              models:
                testResult.models.slice(0, MODEL_PREVIEW_COUNT).join(', ') +
                (testResult.models.length > MODEL_PREVIEW_COUNT ? ', …' : '')
            })}
          </p>
        ) : (
          <p role="alert" className="text-xs text-destructive">
            {testResult.error}
          </p>
        )
      ) : null}
    </SearchableSetting>
  )
}
