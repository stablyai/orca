import { useState } from 'react'
import { KeyRound, Trash2, Zap } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { BotProviderConnectionTestOutcome } from '@/lib/bot-providers'
import type { BotProviderErrorCode } from '../../../../../shared/bots/bot-provider-errors'
import {
  ANTHROPIC_DEFAULT_BASE_URL,
  type ProviderConfigPublicView
} from '../../../../../shared/bots/bot-provider-types'

function errorCodeLabel(code: BotProviderErrorCode): string {
  const labels: Record<BotProviderErrorCode, string> = {
    missing_credential: 'Missing credential',
    remote_credential_missing: 'Remote credential missing',
    host_offline: 'Host offline',
    auth_failed: 'Authentication failed',
    quota_exceeded: 'Quota / spend limit',
    rate_limited: 'Rate limited',
    model_unavailable: 'Model unavailable',
    invalid_base_url: 'Invalid Base URL',
    unverified_base_url: 'Endpoint unverified',
    redirect_blocked: 'Redirect blocked',
    network_error: 'Network error',
    protocol_error: 'Protocol error',
    missing_provider_config: 'Missing provider',
    incompatible_provider_adapter: 'Incompatible adapter',
    credential_storage_unavailable: 'Keychain unavailable',
    provider_in_use: 'Provider in use'
  }
  return labels[code]
}

export function BotProviderSelectedDetails({
  provider,
  modelOverride,
  busy,
  testing,
  testResult,
  onReplaceKey,
  onDeleteKey,
  onDeleteProvider,
  onUpdateBaseUrl,
  onSaveModelOverride,
  onTestConnection
}: {
  provider: ProviderConfigPublicView
  modelOverride: string
  busy: boolean
  testing: boolean
  testResult: BotProviderConnectionTestOutcome | null
  onReplaceKey: (apiKey: string) => Promise<boolean>
  onDeleteKey: () => Promise<void>
  onDeleteProvider: () => Promise<void>
  onUpdateBaseUrl: (baseUrl: string) => Promise<void>
  onSaveModelOverride: (model: string) => Promise<void>
  onTestConnection: (modelOverride: string) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [replaceApiKey, setReplaceApiKey] = useState('')
  const [baseUrlDraft, setBaseUrlDraft] = useState(provider.baseUrl ?? ANTHROPIC_DEFAULT_BASE_URL)
  const [modelDraft, setModelDraft] = useState(modelOverride)

  const submitKey = async (): Promise<void> => {
    if (!replaceApiKey.trim()) {
      return
    }
    const ok = await onReplaceKey(replaceApiKey.trim())
    if (ok) {
      setReplaceApiKey('')
    }
  }

  return (
    <div className="flex flex-col gap-2.5 border-t border-border pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs">
          <KeyRound className="size-3.5 text-muted-foreground" />
          <span className="font-medium text-foreground">
            {t('settings.bots.provider.credentialStatus', 'API Key')}
          </span>
          {provider.credentialProtection === 'os-keychain' ? (
            <Badge variant="secondary">
              {t('settings.bots.provider.keyStored', 'Stored securely')}
            </Badge>
          ) : provider.credentialProtection === 'host-key' ? (
            <Badge variant="secondary">
              {t('settings.bots.provider.keyStoredHostKey', 'Encrypted on host')}
            </Badge>
          ) : provider.credentialProtection === 'none' ? (
            <Badge variant="destructive">
              {t('settings.bots.provider.keychainUnavailable', 'Keychain unavailable')}
            </Badge>
          ) : (
            <Badge variant="destructive">
              {t('settings.bots.provider.keyMissing', 'Missing on this device')}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1">
          {provider.hasCredential ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => void onDeleteKey()}
            >
              {t('settings.bots.provider.clearKey', 'Remove key')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost-destructive"
            size="xs"
            disabled={busy}
            onClick={() => void onDeleteProvider()}
          >
            <Trash2 className="size-3" />
            {t('common.delete', 'Delete')}
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <Input
          density="compact"
          type="password"
          autoComplete="new-password"
          value={replaceApiKey}
          onChange={(event) => setReplaceApiKey(event.target.value)}
          placeholder={
            provider.hasCredential
              ? t('settings.bots.provider.replaceKeyPlaceholder', 'Enter new API key to replace')
              : t('settings.bots.provider.enterKeyPlaceholder', 'Enter API key (never echoed)')
          }
          aria-label={t('settings.bots.provider.apiKeyInput', 'Provider API key')}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !replaceApiKey.trim()}
          onClick={() => void submitKey()}
        >
          {provider.hasCredential
            ? t('settings.bots.provider.replace', 'Replace')
            : t('common.save', 'Save')}
        </Button>
      </div>

      <div className="flex items-center gap-1.5">
        <Input
          density="compact"
          variant="code"
          value={baseUrlDraft}
          onChange={(event) => setBaseUrlDraft(event.target.value)}
          placeholder={ANTHROPIC_DEFAULT_BASE_URL}
          aria-label={t('settings.bots.provider.endpoint', 'Provider Base URL')}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void onUpdateBaseUrl(baseUrlDraft)}
        >
          {t('settings.bots.provider.updateEndpoint', 'Update URL')}
        </Button>
      </div>

      <div className="flex items-center gap-1.5">
        <Input
          density="compact"
          variant="code"
          value={modelDraft}
          onChange={(event) => setModelDraft(event.target.value)}
          placeholder={
            provider.defaultModel
              ? t(
                  'settings.bots.provider.modelOverrideWithDefault',
                  'Model override (default: {{model}})',
                  { model: provider.defaultModel }
                )
              : t(
                  'settings.bots.provider.modelOverridePlaceholder',
                  'Bot model override (optional)'
                )
          }
          aria-label={t('settings.bots.provider.modelOverride', 'Bot model override')}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void onSaveModelOverride(modelDraft)}
        >
          {t('common.save', 'Save')}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={testing || busy || !provider.hasCredential}
          onClick={() => void onTestConnection(modelDraft)}
        >
          <Zap className="size-3.5" />
          {testing
            ? t('settings.bots.provider.testing', 'Testing…')
            : t('settings.bots.provider.testConnection', 'Test connection')}
        </Button>
        {provider.needsReverification ? (
          <Badge variant="warning">
            {t('settings.bots.provider.needsVerification', 'Endpoint unverified')}
          </Badge>
        ) : null}
      </div>

      {testResult ? (
        <div className="rounded-md border border-border bg-background/70 px-2.5 py-2 text-xs">
          {testResult.ok ? (
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <Badge variant="secondary">
                  {t('settings.bots.provider.httpStatus', 'HTTP {{status}}', {
                    status: testResult.statusCode
                  })}
                </Badge>
                <span>{testResult.model}</span>
                {testResult.requestId ? (
                  <span className="font-mono text-muted-foreground">{testResult.requestId}</span>
                ) : null}
              </div>
              <p className="text-muted-foreground">{testResult.billingDisclaimer}</p>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1.5">
                <Badge variant="destructive">{errorCodeLabel(testResult.code)}</Badge>
                {testResult.requestId ? (
                  <span className="font-mono text-muted-foreground">{testResult.requestId}</span>
                ) : null}
              </div>
              <p className="text-muted-foreground">{testResult.message}</p>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
