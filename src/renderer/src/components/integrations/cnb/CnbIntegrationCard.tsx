import { useEffect, useId, useState } from 'react'
import { Boxes } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  IntegrationCardShell,
  IntegrationCardDetails
} from '../presentation/integration-card-shell'
import {
  normalizeCnbReviewRepository,
  type CnbReviewConfiguration
} from '../../../../../shared/source-control/hosted-review/cnb-review-configuration'
import { useTranslate } from '@/i18n/use-translate'
import { useCnbLabels } from '@/components/task-page/cnb/cnb-task-labels'

export function CnbIntegrationCard() {
  const t = useTranslate()
  const label = useCnbLabels()
  const [revision, refresh] = useState(0)
  const [read, setRead] = useState<{ data?: CnbReviewConfiguration; error?: boolean }>({})
  useEffect(() => {
    let active = true
    void window.api.cnbReview!.configuration().then(
      (data) => {
        if (active) {
          setRead({ data })
        }
      },
      () => {
        if (active) {
          setRead({ error: true })
        }
      }
    )
    return () => {
      active = false
    }
  }, [revision])
  const { data, error } = read
  const connected = !!data?.hasToken
  const status = !data
    ? error
      ? label('unavailable')
      : label('loading')
    : connected
      ? t('tasks.cnb.native.tokenConfigured', 'Token configured')
      : label('publicAccess')
  const editor = data ? (
    <CnbReviewEditor
      repo={data.repo ?? ''}
      protectedStore={!!data.protected}
      hasToken={!!data.hasToken}
      revision={revision}
      onSaved={() => refresh((n) => n + 1)}
    />
  ) : (
    <p role="status" className="text-sm text-muted-foreground">
      {label(error ? 'unavailable' : 'loading')}
    </p>
  )
  return (
    <IntegrationCardShell
      name="CNB"
      icon={<Boxes className="size-5" />}
      description={t(
        'tasks.cnb.native.reviewProvider',
        'Pull requests, checks, and review status for CNB repositories.'
      )}
      statusLabel={status}
      statusTone={connected ? 'connected' : 'neutral'}
      checking={!data && !error}
    >
      <IntegrationCardDetails>{editor}</IntegrationCardDetails>
    </IntegrationCardShell>
  )
}

function CnbReviewEditor({
  repo,
  protectedStore,
  hasToken,
  revision,
  onSaved
}: {
  repo: string
  protectedStore: boolean
  hasToken: boolean
  revision: number
  onSaved: () => void
}) {
  const t = useTranslate()
  const label = useCnbLabels()
  const id = useId()
  const [draft, setDraft] = useState(repo)
  const normalizedRepo = normalizeCnbReviewRepository(draft)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [permissions, setPermissions] = useState<{ revision: number; scopes: string[] | null }>()
  const scopes = permissions?.revision === revision ? permissions.scopes : undefined
  useEffect(() => {
    if (!hasToken) {
      return
    }
    let active = true
    void window.api.cnbReview!.scopes().then(
      (value) => {
        if (active) {
          setPermissions({ revision, scopes: value })
        }
      },
      () => {
        if (active) {
          setPermissions({ revision, scopes: null })
        }
      }
    )
    return () => {
      active = false
    }
  }, [hasToken, revision])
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
      setError(
        credential
          ? t(
              'tasks.cnb.native.reviewTokenFailed',
              'Could not update the token. Check the OS keyring.'
            )
          : String(err instanceof Error ? err.message : err)
      )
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
          void save(() => window.api.cnbReview!.setRepository(draft), false)
        }}
      >
        <Label id={`${id}-repo-label`} htmlFor={`${id}-repo`}>
          {label('repository')}
        </Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'tasks.cnb.native.reviewRepository',
            'Default repository for Tasks. Source Control uses the Git remote.'
          )}
        </p>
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
            disabled={busy || !draft.trim() || normalizedRepo === repo}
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
          void save(() => window.api.cnbReview!.setToken(token), true)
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
              {scopes?.length
                ? `${label('scopes')} · ${scopes.join(', ')}`
                : scopes === null
                  ? label('unknown')
                  : label('tokenStored')}
            </p>
            <Button
              variant="ghost"
              type="button"
              size="xs"
              disabled={!protectedStore || busy}
              onClick={() => void save(() => window.api.cnbReview!.setToken(null), true)}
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
