import { runWithFinally } from '@/lib/run-with-finally'
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Lock, LockOpen, ShieldCheck, RefreshCw, Loader2 } from 'lucide-react'
import { Badge } from '../../../ui/badge'
import { Label } from '../../../ui/label'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { KimiBalanceView, useKimiPresentation } from '../../../status-bar/usage/KimiBalanceView'
import {
  useKimiBalance,
  useKimiVisibility,
  setKimiVisibility
} from '../../../status-bar/usage/use-kimi-balance'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Switch } from '../../../ui/switch'
import { canRefreshKimi } from '../../../../../../shared/agent-usage/kimi-api'
import { AccountProvider } from '../account-provider'

export function KimiAccountsSection() {
  const t = useTranslate()
  const balance = useKimiBalance(true)
  const limits = useKimiPresentation(balance)
  const visible = useKimiVisibility()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const api = window.api?.kimiApi
  if (!api) {
    return null
  }
  async function update(action: () => Promise<unknown>, clearDraft = false) {
    setBusy(true)
    setFailed(false)
    if (clearDraft) {
      setDraft('')
    }
    await runWithFinally(action, () => setBusy(false)).catch(() => setFailed(true))
  }
  const configured = balance?.configured === true
  const pendingAutomatic = balance?.pendingAutomatic
  return (
    <AccountProvider
      id="accounts-kimi-api"
      name="Kimi API"
      usageOnly
      configured={configured || balance?.error === 'storage'}
      limits={configured && limits.prepaidBalance ? limits : undefined}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="kimi" size={16} />
          {t('kimiApi.title', 'Kimi API')}
        </span>
      }
      description={t('kimiApi.description', 'Moonshot · CNY')}
    >
      <div className="space-y-2 py-3 text-xs">
        <div className="flex items-start gap-3 py-2">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 flex-1 space-y-0.5">
            {configured && (
              <p className="font-medium">
                {t('auto.components.settings.DeepSeekAccountsSection.keyStored', 'API key saved')}
              </p>
            )}
            <p className="text-muted-foreground">
              {t(
                'kimiApi.help',
                'Encrypted on this desktop. Queries go to api.moonshot.cn. Account-wide balance, separate from Kimi Code. Saving does not query the API.'
              )}
            </p>
          </div>
          <Button
            size="xs"
            className="shrink-0"
            variant="outline"
            disabled={busy || !canRefreshKimi(balance)}
            onClick={() => void update(() => api.refresh(true))}
          >
            {busy ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
            {t('kimiApi.refresh', 'Refresh balance')}
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="kimi-api-key">
            {t('auto.components.settings.DeepSeekAccountsSection.keyTitle', 'API key')}
          </Label>
          <Badge variant={configured ? 'secondary' : 'outline'}>
            {balance?.error === 'storage' ? (
              t('kimiApi.unavailable', 'Storage unavailable')
            ) : configured ? (
              <>
                <Lock className="size-3" />
                {t('auto.components.settings.DeepSeekAccountsSection.saved', 'Saved')}
              </>
            ) : (
              <>
                <LockOpen className="size-3" />
                {t('auto.components.settings.DeepSeekAccountsSection.notSaved', 'Not saved')}
              </>
            )}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="kimi-api-key"
            className="min-w-32 flex-1"
            aria-label={t('kimiApi.key', 'Kimi API Key')}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            maxLength={4096}
            placeholder={
              configured
                ? t('kimiApi.saved', 'Saved · enter a replacement')
                : t('kimiApi.key', 'Kimi API Key')
            }
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button
            size="xs"
            disabled={busy || !draft.trim()}
            onClick={() => void update(() => api.replace(draft), true)}
          >
            {configured ? t('kimiApi.replace', 'Replace') : t('kimiApi.save', 'Save')}
          </Button>
          {(configured || balance?.error === 'storage') && (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void update(() => api.replace(null), true)}
            >
              {t('kimiApi.remove', 'Remove local key')}
            </Button>
          )}
        </div>
        {failed && (
          <p role="alert" className="text-destructive">
            {t('kimiApi.failed', 'Change failed. Check the key and OS keychain.')}
          </p>
        )}
        {balance && (configured || balance.error) && (
          <KimiBalanceView balance={balance} inSettings />
        )}
        {configured && (
          <label className="flex items-center gap-2">
            <Switch
              checked={visible}
              disabled={busy}
              onCheckedChange={(enabled) =>
                void update(async () => {
                  if (!enabled && (balance?.automatic || pendingAutomatic != null)) {
                    await api.automatic(false, balance.preferenceRevision)
                  }
                  setKimiVisibility(enabled)
                })
              }
            />
            {t('kimiApi.visible', 'Show in the local status bar and Usage')}
          </label>
        )}
        {configured && visible && (
          <label className="flex items-center gap-2">
            <Switch
              id="kimi-api-automatic"
              checked={balance?.automatic ?? false}
              disabled={busy || balance?.error === 'unauthorized' || balance?.error === 'forbidden'}
              onCheckedChange={(enabled) =>
                void update(() => api.automatic(enabled, balance.preferenceRevision))
              }
            />
            {t(
              'kimiApi.automatic',
              'Auto-refresh about every 15 minutes (remember on this device)'
            )}
          </label>
        )}
        {balance && pendingAutomatic != null && (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-destructive">
              {t(
                'kimiApi.paused',
                'Auto-refresh is paused for this session. The setting may not be saved.'
              )}
            </p>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !configured}
              onClick={() =>
                void update(() => api.automatic(pendingAutomatic, balance.preferenceRevision))
              }
            >
              {pendingAutomatic
                ? t('kimiApi.retryOn', 'Retry enabling auto-refresh')
                : t('kimiApi.retryOff', 'Retry disabling auto-refresh')}
            </Button>
          </div>
        )}
      </div>
    </AccountProvider>
  )
}
