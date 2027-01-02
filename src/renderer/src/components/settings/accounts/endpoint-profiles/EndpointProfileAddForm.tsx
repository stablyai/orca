import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  endpointProfileAgentsFor,
  ENDPOINT_PROFILE_PRESETS,
  type EndpointProfilePreset
} from '#shared/endpoint-profiles/endpoint-profile-presets'
import {
  ENDPOINT_PROFILE_API_KEY_MAX_LENGTH,
  type EndpointProfileAddInput,
  type EndpointProfileAgent,
  type EndpointProfileProtocol
} from '#shared/endpoint-profiles/endpoint-profile-types'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { EndpointProfileAgentChecks } from './EndpointProfileAgentChecks'
import { useEndpointProfileProtocolLabel } from './endpoint-profile-labels'

const CUSTOM_PRESET = 'custom'

export function EndpointProfileAddForm({
  hostLabel,
  busy,
  onAdd,
  onCancel
}: {
  hostLabel: string | null
  busy: boolean
  onAdd: (input: EndpointProfileAddInput) => Promise<boolean>
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const protocolLabel = useEndpointProfileProtocolLabel()
  const [presetId, setPresetId] = useState(ENDPOINT_PROFILE_PRESETS[0]?.id ?? CUSTOM_PRESET)
  const preset: EndpointProfilePreset | undefined = ENDPOINT_PROFILE_PRESETS.find(
    (candidate) => candidate.id === presetId
  )
  const [label, setLabel] = useState(preset?.label ?? '')
  const [protocol, setProtocol] = useState<EndpointProfileProtocol>(preset?.protocol ?? 'openai')
  const [baseUrl, setBaseUrl] = useState(preset?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState('')
  const [agents, setAgents] = useState<EndpointProfileAgent[]>(preset?.agents ?? [])

  const choosePreset = (id: string): void => {
    const next = ENDPOINT_PROFILE_PRESETS.find((candidate) => candidate.id === id)
    setPresetId(id)
    setLabel(next?.label ?? '')
    setProtocol(next?.protocol ?? 'openai')
    setBaseUrl(next?.baseUrl ?? '')
    setAgents(next?.agents ?? [])
  }

  const canSave = label.trim() !== '' && baseUrl.trim() !== '' && apiKey.trim() !== '' && !busy

  const save = async (): Promise<void> => {
    const saved = await onAdd({
      label: label.trim(),
      protocol,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      ...(preset ? { presetId: preset.id } : {}),
      agents
    })
    if (saved) {
      setApiKey('')
      onCancel()
    }
  }

  return (
    <form
      className="space-y-3 py-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave) {
          void save()
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="endpoint-profile-preset">
            {t('accounts.endpointProfiles.preset', 'Provider')}
          </Label>
          <Select value={presetId} onValueChange={choosePreset}>
            <SelectTrigger id="endpoint-profile-preset" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ENDPOINT_PROFILE_PRESETS.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {candidate.label}
                </SelectItem>
              ))}
              <SelectItem value={CUSTOM_PRESET}>
                {t('accounts.endpointProfiles.custom', 'Custom')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="endpoint-profile-label">
            {t('accounts.endpointProfiles.label', 'Label')}
          </Label>
          <Input
            id="endpoint-profile-label"
            value={label}
            maxLength={80}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="endpoint-profile-protocol">
            {t('accounts.endpointProfiles.protocol', 'Protocol')}
          </Label>
          <Select
            value={protocol}
            disabled={preset !== undefined}
            onValueChange={(value) => {
              const next = value === 'anthropic' ? 'anthropic' : 'openai'
              setProtocol(next)
              setAgents((current) =>
                current.filter((agent) => endpointProfileAgentsFor(next).includes(agent))
              )
            }}
          >
            <SelectTrigger id="endpoint-profile-protocol" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="openai">{protocolLabel('openai')}</SelectItem>
              <SelectItem value="anthropic">{protocolLabel('anthropic')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="endpoint-profile-base-url">
            {t('accounts.endpointProfiles.baseUrl', 'Base URL')}
          </Label>
          <Input
            id="endpoint-profile-base-url"
            value={baseUrl}
            disabled={preset !== undefined}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder={t(
              'accounts.endpointProfiles.baseUrlPlaceholder',
              'https://api.example.com/v1'
            )}
            spellCheck={false}
            variant="code"
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="endpoint-profile-api-key">
          {t('accounts.endpointProfiles.apiKey', 'API key')}
        </Label>
        <Input
          id="endpoint-profile-api-key"
          type="password"
          autoComplete="off"
          value={apiKey}
          maxLength={ENDPOINT_PROFILE_API_KEY_MAX_LENGTH}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={preset?.keyPlaceholder ?? ''}
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">
          {hostLabel === null
            ? t(
                'accounts.endpointProfiles.keyHelp',
                'Stored locally, encrypted when the OS supports it, and sent only to this base URL.'
              )
            : t(
                'accounts.endpointProfiles.keyOnHostHelp',
                'Stored on {{host}} and sent from there only to this base URL.',
                { host: hostLabel }
              )}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label>{t('accounts.endpointProfiles.agents', 'Agents that may use it')}</Label>
        <EndpointProfileAgentChecks
          protocol={protocol}
          value={agents}
          disabled={busy}
          onChange={setAgents}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={onCancel}>
          {t('accounts.endpointProfiles.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="xs" disabled={!canSave}>
          {busy ? <Loader2 className="size-3 animate-spin" /> : null}
          {t('accounts.endpointProfiles.save', 'Save profile')}
        </Button>
      </div>
    </form>
  )
}
