import { runWithFinally } from '@/lib/run-with-finally'
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Lock, LockOpen, ShieldCheck, RefreshCw, Loader2 } from 'lucide-react'
import { Badge } from '../../../ui/badge'
import { Label } from '../../../ui/label'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useKimiRefresh } from '../../../status-bar/usage/use-kimi-refresh'
import {
  KimiBalanceDetails,
  KimiRefreshError,
  useKimiPresentation
} from '../../../status-bar/usage/KimiBalanceView'
import { useKimiBalance } from '../../../status-bar/usage/use-kimi-balance'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Switch } from '../../../ui/switch'
import { canRefreshKimi } from '../../../../../../shared/agent-usage/kimi-api'
import { AccountProvider } from '../account-provider'

export function KimiAccountsSection() {
  const t = useTranslate()
  const balance = useKimiBalance(true)
  const limits = useKimiPresentation(balance)
  const visible = !balance?.hidden
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const manual = useKimiRefresh(balance?.preferenceRevision, balance?.updatedAt)
  const busy = saving || manual.busy
  const [failure, setFailure] = useState<'stale' | 'failed' | null>(null)
  const api = window.api?.kimiApi
  if (!api) {
    return null
  }
  async function update(action: () => Promise<unknown>, clearDraft = false) {
    manual.clear()
    setSaving(true)
    setFailure(null)
    if (clearDraft) {
      setDraft('')
    }
    await runWithFinally(action, () => setSaving(false)).catch(() => setFailure('failed'))
  }
  function changeKey(key: string | null) {
    if (!api || !balance) {
      return
    }
    const revision = balance.preferenceRevision
    void update(async () => {
      const result = await api.replace(key, revision)
      if (result.changeSkipped === 'stale') {
        setFailure('stale')
      }
    }, true)
  }
  const configured = balance?.configured === true
  const mayHaveKey = configured || balance?.error === 'storage'
  const pendingAutomatic = balance?.pendingAutomatic
  const pendingVisibility = balance?.pendingVisibility
  const unconfirmed = balance?.keySaveUnconfirmed
  const changeErrors = {
    unconfirmed: t(
      'kimiApi.unconfirmed',
      'The entered key is active, but saving it could not be confirmed. Enter it again to retry.'
    ),
    different: t(
      'kimiApi.different',
      'The key change failed. A previously stored key is still active.'
    ),
    absent: t('kimiApi.absent', 'The key change could not be confirmed. No local key was found.'),
    unknown: t('kimiApi.unknown', 'The key change failed and the active key could not be verified.')
  }
  return (
    <AccountProvider
      id="accounts-kimi-api"
      name="Kimi API"
      usageOnly
      configured={mayHaveKey}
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
            {configured && !unconfirmed && (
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
            disabled={busy || !canRefreshKimi(balance ?? null)}
            onClick={() => {
              setFailure(null)
              void manual.refresh()
            }}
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
            {balance === undefined ? (
              t('kimiApi.checking', 'Checking key status…')
            ) : !balance || balance.error === 'storage' ? (
              t('kimiApi.unavailable', 'Storage unavailable')
            ) : unconfirmed ? (
              t('kimiApi.unverified', 'Save unconfirmed')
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
              configured && !unconfirmed
                ? t('kimiApi.saved', 'Saved · enter a replacement')
                : t('kimiApi.key', 'Kimi API Key')
            }
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button
            size="xs"
            disabled={busy || !balance || !draft.trim()}
            onClick={() => changeKey(draft)}
          >
            {mayHaveKey ? t('kimiApi.replace', 'Replace') : t('kimiApi.save', 'Save')}
          </Button>
          {mayHaveKey && (
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => changeKey(null)}>
              {t('kimiApi.remove', 'Remove local key')}
            </Button>
          )}
        </div>
        {balance?.keyChangeError && (
          <p role="alert" className="text-destructive">
            {changeErrors[balance.keyChangeError]}
          </p>
        )}
        {failure && (
          <p role="alert" className="text-destructive">
            {failure === 'stale'
              ? t(
                  'kimiApi.changeSkipped',
                  'Settings changed. The key change was skipped. Check the current status before retrying.'
                )
              : t('kimiApi.failed', 'Change failed. Check the key and OS keychain.')}
          </p>
        )}
        <KimiRefreshError error={manual.error} />
        {balance && (configured || balance.error) && (
          <KimiBalanceDetails balance={balance} manual={manual} inSettings />
        )}
        {configured && (
          <label className="flex items-center gap-2">
            <Switch
              checked={visible}
              disabled={busy}
              onCheckedChange={(enabled) =>
                void update(() => api.visibility(enabled, balance.preferenceRevision))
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
              disabled={
                busy ||
                pendingVisibility !== undefined ||
                balance?.error === 'unauthorized' ||
                balance?.error === 'forbidden'
              }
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
                void update(() =>
                  pendingVisibility === undefined
                    ? api.automatic(pendingAutomatic, balance.preferenceRevision)
                    : api.visibility(pendingVisibility, balance.preferenceRevision)
                )
              }
            >
              {pendingVisibility !== undefined
                ? pendingVisibility
                  ? t('kimiApi.retryShow', 'Retry showing the meter')
                  : t('kimiApi.retryHide', 'Retry hiding the meter')
                : pendingAutomatic
                  ? t('kimiApi.retryOn', 'Retry enabling auto-refresh')
                  : t('kimiApi.retryOff', 'Retry disabling auto-refresh')}
            </Button>
          </div>
        )}
      </div>
    </AccountProvider>
  )
}
