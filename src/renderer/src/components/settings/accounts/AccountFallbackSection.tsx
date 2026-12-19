import { useEffect, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { getObservedAccountUsage } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import {
  buildQuiboFallbackPolicy,
  previewQuiboFallback,
  QUIBO_CLAUDE_WORKER_ENV,
  type QuiboFallbackEntry,
  type QuiboFallbackReading,
  type QuiboFallbackState
} from '../../../../../shared/quibo-account-fallback'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import { getProviderAccountRuntime } from '../../provider-accounts/provider-account-visibility'

function downloadJson(fileName: string, value: unknown): void {
  const url = URL.createObjectURL(
    new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json' })
  )
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(url)
}

/** Hidden where the accounts on screen are not this computer's, or there is nothing to fall back to. */
export function AccountFallbackSection({
  model
}: {
  model: AccountsPaneSectionModel
}): React.JSX.Element | null {
  if (
    model.searchQuery ||
    model.isRemoteAccountScope ||
    isWebClientLocation() ||
    model.claudeAccounts.accounts.length === 0
  ) {
    return null
  }
  return <AccountFallbackPreview model={model} />
}

function AccountFallbackPreview({ model }: { model: AccountsPaneSectionModel }): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(60_000)
  const cursorUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.cursor)
  const [cursorSignedIn, setCursorSignedIn] = useState<boolean | null>(null)
  // The dispatcher's environment is not visible from here, so the gate is a preview choice.
  const [allowClaudeWorker, setAllowClaudeWorker] = useState(false)

  useEffect(() => {
    let active = true
    window.api.cursorAccounts.getStatus().then(
      (value) => active && setCursorSignedIn(value.signedIn),
      () => active && setCursorSignedIn(false)
    )
    return () => {
      active = false
    }
  }, [])

  const accounts = model.claudeAccounts.accounts.filter(
    (account) =>
      getProviderAccountRuntime(account).runtime !== 'host' ||
      model.pausedAccounts?.isPaused('claude', account.id) !== true
  )
  const policy = buildQuiboFallbackPolicy(
    accounts.map((account) => ({
      accountId: account.id,
      label: getManagedAccountPrimaryLabel(account)
    }))
  )
  const readingFor = (entry: QuiboFallbackEntry): QuiboFallbackReading => {
    if (entry.provider === 'cursor') {
      return { signedOut: cursorSignedIn === false, windows: [cursorUsage?.monthly] }
    }
    const account = accounts.find((candidate) => candidate.id === entry.accountId)
    if (!account || account.needsSignIn) {
      return { signedOut: true, windows: [] }
    }
    const reading = getObservedAccountUsage(model.claudeAccountUsage, {
      accountId: account.id,
      ...getProviderAccountRuntime(account)
    })
    return { signedOut: false, windows: [reading?.session, reading?.weekly] }
  }
  const preview = previewQuiboFallback(policy, readingFor, {
    allowClaudeWorker,
    now
  })

  const name = (entry: QuiboFallbackEntry | null): string =>
    entry === null
      ? t('accounts.fallback.none', 'None')
      : entry.provider === 'cursor'
        ? 'Cursor'
        : entry.label
  const labels: Record<QuiboFallbackState, string> = {
    available: t('accounts.fallback.available', 'Available'),
    'usage-unknown': t('accounts.fallback.usageUnknown', 'Usage not checked'),
    exhausted: t('accounts.fallback.exhausted', 'Quota used up'),
    'signed-out': t('accounts.fallback.signedOut', 'Not signed in'),
    gated: t('accounts.fallback.gated', 'Not allowed')
  }
  const title = t('accounts.fallback.title', 'Account fallback')

  return (
    <section aria-label={title} className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="mr-auto text-sm font-medium text-foreground">{title}</h3>
        <Button
          variant="outline"
          size="sm"
          onClick={() => downloadJson('quibo-account-fallback.json', policy)}
        >
          {t('accounts.fallback.export', 'Export JSON')}
        </Button>
      </div>
      <SettingsSwitchRow
        label={t('accounts.fallback.allowClaude', 'Preview with Claude workers allowed')}
        description={t(
          'accounts.fallback.allowClaudeDescription',
          'The dispatcher uses Claude accounts only when {{value0}}=1.',
          { value0: QUIBO_CLAUDE_WORKER_ENV }
        )}
        checked={allowClaudeWorker}
        onChange={() => setAllowClaudeWorker(!allowClaudeWorker)}
      />
      <ol aria-label={title} className="divide-y divide-border rounded-lg border border-border">
        {preview.rows.map(({ entry, state }) => (
          <li
            key={entry.provider === 'cursor' ? 'cursor' : entry.accountId}
            className="flex items-center gap-2 px-3 py-2 text-[13px]"
          >
            <AgentIcon agent={entry.provider} size={14} />
            <span className="min-w-0 flex-1 truncate text-foreground">{name(entry)}</span>
            <Badge variant={state === 'available' ? 'secondary' : 'outline'}>{labels[state]}</Badge>
          </li>
        ))}
      </ol>
      <p className="text-settings-detail text-muted-foreground" role="status">
        {t('accounts.fallback.preview', 'Used now: {{value0}}. Next fallback: {{value1}}.', {
          value0: name(preview.current),
          value1: name(preview.next)
        })}
      </p>
    </section>
  )
}
