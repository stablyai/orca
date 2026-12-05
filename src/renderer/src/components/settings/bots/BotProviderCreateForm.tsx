import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { ANTHROPIC_DEFAULT_BASE_URL } from '../../../../../shared/bots/bot-provider-types'

export type NewBotProviderDraft = {
  displayName: string
  baseUrl?: string
  defaultModel?: string
  apiKey?: string
}

export function BotProviderCreateForm({
  busy,
  onSave,
  onCancel
}: {
  busy: boolean
  onSave: (draft: NewBotProviderDraft) => Promise<boolean>
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState(ANTHROPIC_DEFAULT_BASE_URL)
  const [defaultModel, setDefaultModel] = useState('')
  const [apiKey, setApiKey] = useState('')

  const handleSave = async (): Promise<void> => {
    const saved = await onSave({
      displayName: name.trim(),
      baseUrl: baseUrl.trim() || undefined,
      defaultModel: defaultModel.trim() || undefined,
      apiKey: apiKey.trim() || undefined
    })
    if (saved) {
      setApiKey('')
      setName('')
      setDefaultModel('')
      setBaseUrl(ANTHROPIC_DEFAULT_BASE_URL)
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-background/60 p-2.5">
      <Input
        density="compact"
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder={t(
          'settings.bots.provider.namePlaceholder',
          'Provider name (e.g. Claude API Org)'
        )}
        aria-label={t('settings.bots.provider.name', 'Provider name')}
      />
      <Input
        density="compact"
        variant="code"
        value={baseUrl}
        onChange={(event) => setBaseUrl(event.target.value)}
        placeholder={ANTHROPIC_DEFAULT_BASE_URL}
        aria-label={t('settings.bots.provider.baseUrl', 'Base URL')}
      />
      <Input
        density="compact"
        variant="code"
        value={defaultModel}
        onChange={(event) => setDefaultModel(event.target.value)}
        placeholder={t(
          'settings.bots.provider.defaultModelPlaceholder',
          'Default model (optional)'
        )}
        aria-label={t('settings.bots.provider.defaultModel', 'Default model')}
      />
      <Input
        density="compact"
        type="password"
        autoComplete="new-password"
        value={apiKey}
        onChange={(event) => setApiKey(event.target.value)}
        placeholder={t(
          'settings.bots.provider.apiKeyPlaceholder',
          'API key (stored in OS keychain, never shown again)'
        )}
        aria-label={t('settings.bots.provider.apiKey', 'API key')}
      />
      <div className="flex items-center justify-end gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setApiKey('')
            onCancel()
          }}
        >
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => void handleSave()}>
          {t('common.save', 'Save')}
        </Button>
      </div>
    </div>
  )
}
