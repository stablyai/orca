import { useEffect, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { QuiboProviderStatus } from '../../../../../shared/quibo-provider-status'
import { Badge } from '../../ui/badge'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

type Availability = 'ready' | 'signed-out' | 'checking' | 'no-model' | 'unreachable'

type UsageStatus = { status: string } | null | undefined

function accountAvailability(usage: UsageStatus, accountCount: number): Availability {
  if (usage?.status === 'ok' || accountCount > 0) {
    return 'ready'
  }
  return !usage || usage.status === 'idle' || usage.status === 'fetching'
    ? 'checking'
    : 'signed-out'
}

function signedInAvailability(signedIn: boolean | null): Availability {
  return signedIn === null ? 'checking' : signedIn ? 'ready' : 'signed-out'
}

/** Hidden where this computer's CLI configs do not describe the accounts on screen. */
export function ProviderStatusSummary({
  model
}: {
  model: AccountsPaneSectionModel
}): React.JSX.Element | null {
  if (model.searchQuery || model.isRemoteAccountScope || isWebClientLocation()) {
    return null
  }
  return (
    <ProviderStatusRows
      claudeAccountCount={model.claudeAccounts.accounts.length}
      codexAccountCount={model.codexAccounts.accounts.length}
    />
  )
}

export function ProviderStatusRows({
  claudeAccountCount,
  codexAccountCount
}: {
  claudeAccountCount: number
  codexAccountCount: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const claudeUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.claude)
  const codexUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.codex)
  const [status, setStatus] = useState<QuiboProviderStatus | null>(null)
  const [cursorSignedIn, setCursorSignedIn] = useState<boolean | null>(null)
  const [grokSignedIn, setGrokSignedIn] = useState<boolean | null>(null)

  useEffect(() => {
    let active = true
    const load = <T,>(request: Promise<T>, apply: (value: T) => void, fail?: () => void): void => {
      request.then(
        (value) => active && apply(value),
        () => active && fail?.()
      )
    }
    load(window.api.quiboProviders.getStatus(), setStatus)
    load(
      window.api.cursorAccounts.getStatus(),
      (value) => setCursorSignedIn(value.signedIn),
      () => setCursorSignedIn(false)
    )
    load(
      window.api.grokAccounts.getStatus(),
      (value) => setGrokSignedIn(value.signedIn),
      () => setGrokSignedIn(false)
    )
    return () => {
      active = false
    }
  }, [])

  if (!status) {
    return null
  }

  const labels: Record<Availability, string> = {
    ready: t('accounts.providerStatus.ready', 'Available'),
    'signed-out': t('accounts.providerStatus.signedOut', 'Not signed in'),
    checking: t('accounts.providerStatus.checking', 'Checking'),
    'no-model': t('accounts.providerStatus.noModel', 'No Qwen model'),
    unreachable: t('accounts.providerStatus.unreachable', 'Not running')
  }
  const defaultModel = t('accounts.providerStatus.defaultModel', 'Default model')
  const rows = [
    {
      agent: 'claude',
      name: 'Claude',
      availability: accountAvailability(claudeUsage, claudeAccountCount),
      model: status.models.claude ?? defaultModel
    },
    {
      agent: 'codex',
      name: 'Codex',
      availability: accountAvailability(codexUsage, codexAccountCount),
      model: status.models.codex ?? defaultModel
    },
    {
      agent: 'cursor',
      name: 'Cursor',
      availability: signedInAvailability(cursorSignedIn),
      model: status.models.cursor ?? defaultModel
    },
    {
      agent: 'grok',
      name: 'Grok',
      availability: signedInAvailability(grokSignedIn),
      model: status.models.grok ?? defaultModel
    },
    {
      agent: 'qwen-code',
      name: t('accounts.providerStatus.localQwen', 'Local Qwen'),
      availability: status.qwen.state,
      model: status.qwen.model
    }
  ] as const

  return (
    <ul
      aria-label={t('accounts.providerStatus.title', 'Provider status')}
      className="divide-y divide-border rounded-lg border border-border"
    >
      {rows.map((row) => (
        <li key={row.agent} className="flex items-center gap-2 px-3 py-2 text-[13px]">
          <AgentIcon agent={row.agent} size={14} />
          <span className="w-24 shrink-0 text-foreground">{row.name}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{row.model}</span>
          <Badge variant={row.availability === 'ready' ? 'secondary' : 'outline'}>
            {labels[row.availability]}
          </Badge>
        </li>
      ))}
    </ul>
  )
}
