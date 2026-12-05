import { useId, useState } from 'react'
import { Boxes } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  IntegrationCardShell,
  IntegrationCardDetails
} from '../presentation/integration-card-shell'
import { useCnbInstalled } from '@/components/task-page/cnb/use-cnb-installed'
import { openPluginsSettings } from '@/components/settings/navigation/open-plugins-settings'
import { useTranslate } from '@/i18n/use-translate'
import { useCnbRead, requestCnb } from '@/components/task-page/cnb/cnb-task-client'
import { useCnbLabels } from '@/components/task-page/cnb/cnb-task-labels'

export function CnbIntegrationCard() {
  const installed = useCnbInstalled()
  const t = useTranslate()
  const label = useCnbLabels()
  const [revision, refresh] = useState(0)
  const { data, error } = useCnbRead(installed ? { mode: 'config' } : null, revision, true)
  const connected = !!data?.repo && !!data.hasToken
  const status = !data
    ? error
      ? label('unavailable')
      : label('loading')
    : connected
      ? label('configured')
      : !data.repo
        ? label('chooseRepository')
        : label('publicAccess')
  const editor = data ? (
    <CnbConnectorEditor
      repo={data.repo ?? ''}
      protectedStore={!!data.protected}
      hasToken={!!data.hasToken}
      native={!!data.nativeVersion}
      revision={revision}
      onSaved={() => refresh((n) => n + 1)}
    />
  ) : (
    <p role="status" className="text-sm text-muted-foreground">
      {error || label('loading')}
    </p>
  )
  return (
    <IntegrationCardShell
      name="CNB"
      icon={<Boxes className="size-5" />}
      description={label('localProvider')}
      statusLabel={installed ? status : t('tasks.cnb.native.pluginInactive', 'Plugin not active')}
      statusTone={connected && installed ? 'connected' : 'neutral'}
      checking={installed && !data && !error}
      actions={
        !installed && (
          <Button size="sm" variant="outline" onClick={openPluginsSettings}>
            {t('plugins.requiredFailures.open', 'Open Plugins')}
          </Button>
        )
      }
    >
      {installed && (
        <IntegrationCardDetails>
          {editor}
          {data && error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </IntegrationCardDetails>
      )}
    </IntegrationCardShell>
  )
}

function CnbConnectorEditor({
  repo,
  protectedStore,
  hasToken,
  native,
  revision,
  onSaved
}: {
  repo: string
  protectedStore: boolean
  hasToken: boolean
  native: boolean
  revision: number
  onSaved: () => void
}) {
  const label = useCnbLabels()
  const id = useId()
  const [draft, setDraft] = useState(repo)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const permissions = useCnbRead(
    native && hasToken && repo ? { mode: 'scopes', repo } : null,
    revision
  )
  async function save(write: () => Promise<unknown>, credential: boolean) {
    if (busy) {
      return
    }
    setBusy(true)
    setError('')
    try {
      await write()
      onSaved()
    } catch (err) {
      setError(credential ? label('tokenFailed') : String(err instanceof Error ? err.message : err))
    }
    if (credential) {
      setToken('')
    }
    setBusy(false)
  }
  return (
    <div className="grid gap-4">
      <form
        aria-labelledby={`${id}-repo-label`}
        className="grid gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          void save(async () => {
            const result = await requestCnb({ mode: 'configure', repo: draft })
            setDraft((value) => (value === draft ? (result.repo ?? value) : value))
          }, false)
        }}
      >
        <Label id={`${id}-repo-label`} htmlFor={`${id}-repo`}>
          {label('repository')}
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-32 flex-1"
            required
            id={`${id}-repo`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={label('repoHint')}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !draft.trim() || draft.trim() === repo}
          >
            {label('save')}
          </Button>
        </div>
      </form>
      <form
        aria-labelledby={`${id}-token-label`}
        className="grid gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          void save(() => window.api.plugins.updateCnbToken!(token), true)
        }}
      >
        <Label id={`${id}-token-label`} htmlFor={`${id}-token`}>
          {label('accessToken')}
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-32 flex-1"
            required
            disabled={!protectedStore || busy}
            id={`${id}-token`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={hasToken ? label('replaceToken') : label('accessToken')}
          />
          <Button size="sm" variant="outline" disabled={!protectedStore || busy || !token.trim()}>
            {label('saveToken')}
          </Button>
        </div>
        {!protectedStore && (
          <p className="text-xs text-muted-foreground">{label('keyringUnavailable')}</p>
        )}
        {hasToken && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 break-words text-xs text-muted-foreground">
              {permissions.data?.scopes?.length
                ? `${label('scopes')} · ${permissions.data.scopes.join(', ')}`
                : permissions.error
                  ? label('unknown')
                  : label('tokenStored')}
            </p>
            <Button
              variant="ghost"
              type="button"
              size="xs"
              disabled={!protectedStore || busy}
              onClick={() => void save(() => window.api.plugins.updateCnbToken!(null), true)}
            >
              {label('removeToken')}
            </Button>
          </div>
        )}
      </form>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
