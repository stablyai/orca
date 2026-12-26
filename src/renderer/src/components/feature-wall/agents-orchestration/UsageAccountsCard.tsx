import { useEffect, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import { cn } from '@/lib/class-names'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  getClaudeAccountErrorDescription,
  getClaudeOnboardingSignInErrorDescription,
  getCodexAccountErrorDescription,
  getCodexOnboardingSignInErrorDescription,
  isClaudeSignInClosedEarly,
  isCodexSignInClosedEarly
} from '@/lib/provider-accounts/provider-account-action-errors'
import {
  beginSignInAttempt,
  showSignInClosedEarlyToast
} from '@/lib/provider-accounts/sign-in-retry-toast'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import { getFeatureWallUsageProviderConnection } from '../completion/feature-wall-usage-tracking'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type ConnectAction = 'idle' | 'adding'

function ConnectionPill(props: { connected: boolean; label: string }): JSX.Element {
  const { connected, label } = props
  return (
    <span
      className={cn(
        'inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium',
        connected
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
          : 'border-border bg-background text-muted-foreground'
      )}
    >
      <span
        className={cn(
          'size-1.5 rounded-full',
          connected ? 'bg-emerald-500' : 'bg-muted-foreground'
        )}
      />
      <span className="truncate">{label}</span>
    </span>
  )
}

function ProviderRow(props: {
  icon: ReactNode
  name: string
  description: string
  connected: boolean
  connectionLabel: string
  isAdding: boolean
  onSignIn: () => void
}): JSX.Element {
  const t = useTranslate()
  const { icon, name, description, connected, connectionLabel, isAdding, onSignIn } = props
  return (
    <div className="rounded-lg border border-border bg-muted/20">
      <div className="flex items-center gap-3 px-3 py-2">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-foreground">
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-semibold leading-tight text-foreground">{name}</h3>
            <ConnectionPill connected={connected} label={connectionLabel} />
          </div>
          <p className="mt-0.5 truncate text-[11.5px] leading-snug text-muted-foreground">
            {description}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {connected ? null : (
            <Button size="sm" onClick={onSignIn} disabled={isAdding}>
              {isAdding ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Plus className="size-3.5" />
              )}
              {isAdding
                ? t(
                    'auto.components.feature.wall.agents.orchestration.UsageAccountsCard.945865332e',
                    'Signing in'
                  )
                : t(
                    'auto.components.feature.wall.agents.orchestration.UsageAccountsCard.29d0653961',
                    'Sign in'
                  )}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

export function UsageAccountsCard(props: {
  onAccountStateChange?: () => void | Promise<void>
}): JSX.Element {
  const t = useTranslate()
  const { onAccountStateChange } = props
  const fetchSettings = appStoreActions.fetchSettings
  const rateLimits = useAppStoreKey('rateLimits')
  const fetchRateLimits = appStoreActions.fetchRateLimits
  const mountedRef = useMountedRef()

  const [claudeAccounts, setClaudeAccounts] = useState<ClaudeRateLimitAccountsState>()
  const [codexAccounts, setCodexAccounts] = useState<CodexRateLimitAccountsState>()
  const [claudeAction, setClaudeAction] = useState<ConnectAction>('idle')
  const [codexAction, setCodexAction] = useState<ConnectAction>('idle')
  const inFlightRef = useRef({ claude: false, codex: false })
  const onAccountStateChangeRef = useRef(onAccountStateChange)

  useEffect(() => {
    onAccountStateChangeRef.current = onAccountStateChange
  }, [onAccountStateChange])

  // Fetch once per mount; inline sign-in flows refresh account state afterward.
  useEffect(() => {
    let stale = false
    void fetchRateLimits()
    void (async () => {
      try {
        const next = await window.api.claudeAccounts.list()
        if (!stale) {
          setClaudeAccounts(next)
        }
      } catch {
        // Leave the account state unknown.
      }
    })()
    void (async () => {
      try {
        const next = await window.api.codexAccounts.list()
        if (!stale) {
          setCodexAccounts(next)
        }
      } catch {
        // Leave the account state unknown.
      }
    })()
    return () => {
      stale = true
    }
  }, [fetchRateLimits])

  const claudeConnection = getFeatureWallUsageProviderConnection(
    {
      managedAccountCount: claudeAccounts?.accounts.length,
      systemDefaultDisplayName:
        rateLimits.claudeTarget.runtime === 'host'
          ? claudeAccounts?.systemDefaultDisplayName
          : undefined,
      provider: rateLimits.claude
    },
    t
  )
  const codexConnection = getFeatureWallUsageProviderConnection(
    {
      managedAccountCount: codexAccounts?.accounts.length,
      systemDefaultDisplayName:
        rateLimits.codexTarget.runtime === 'host'
          ? codexAccounts?.systemDefaultDisplayName
          : undefined,
      provider: rateLimits.codex
    },
    t
  )

  const handleClaudeSignIn = async (): Promise<void> => {
    if (inFlightRef.current.claude) {
      return
    }
    inFlightRef.current.claude = true
    const attempt = beginSignInAttempt('claude')
    setClaudeAction('adding')
    try {
      const next = await window.api.claudeAccounts.add()
      if (mountedRef.current) {
        setClaudeAccounts(next)
      }
      await fetchSettings()
      if (mountedRef.current) {
        await onAccountStateChangeRef.current?.()
        if (mountedRef.current) {
          toast.success(
            t(
              'auto.components.feature.wall.agents.orchestration.UsageAccountsCard.9ddeb558f9',
              'Claude account added.'
            )
          )
        }
      }
    } catch (error) {
      if (mountedRef.current) {
        if (isClaudeSignInClosedEarly(error)) {
          showSignInClosedEarlyToast(
            'claude',
            attempt,
            getClaudeAccountErrorDescription(error),
            () => {
              if (mountedRef.current) {
                void handleClaudeSignIn()
              }
            }
          )
        } else {
          toast.error(
            t(
              'auto.components.feature.wall.agents.orchestration.UsageAccountsCard.4e71d72912',
              'Claude sign-in failed.'
            ),
            { description: getClaudeOnboardingSignInErrorDescription(error) }
          )
        }
      }
    } finally {
      inFlightRef.current.claude = false
      if (mountedRef.current) {
        setClaudeAction('idle')
      }
    }
  }

  const handleCodexSignIn = async (): Promise<void> => {
    if (inFlightRef.current.codex) {
      return
    }
    inFlightRef.current.codex = true
    const attempt = beginSignInAttempt('codex')
    setCodexAction('adding')
    try {
      const next = await window.api.codexAccounts.add()
      if (mountedRef.current) {
        setCodexAccounts(next)
      }
      await fetchSettings()
      if (mountedRef.current) {
        await onAccountStateChangeRef.current?.()
        if (mountedRef.current) {
          toast.success(
            t(
              'auto.components.feature.wall.agents.orchestration.UsageAccountsCard.c7b90c140b',
              'Codex account added.'
            )
          )
        }
      }
    } catch (error) {
      if (mountedRef.current) {
        if (isCodexSignInClosedEarly(error)) {
          showSignInClosedEarlyToast(
            'codex',
            attempt,
            getCodexAccountErrorDescription(error),
            () => {
              if (mountedRef.current) {
                void handleCodexSignIn()
              }
            }
          )
        } else {
          toast.error(
            t(
              'auto.components.feature.wall.agents.orchestration.UsageAccountsCard.8919321417',
              'Codex sign-in failed.'
            ),
            { description: getCodexOnboardingSignInErrorDescription(error) }
          )
        }
      }
    } finally {
      inFlightRef.current.codex = false
      if (mountedRef.current) {
        setCodexAction('idle')
      }
    }
  }

  return (
    <div className="flex flex-col gap-2.5">
      <ProviderRow
        icon={<ClaudeIcon size={16} />}
        name="Claude"
        description={t(
          'auto.components.feature.wall.agents.orchestration.UsageAccountsCard.d90d2e1f6d',
          'Track session and weekly usage.'
        )}
        connected={claudeConnection.connected}
        connectionLabel={claudeConnection.label}
        isAdding={claudeAction === 'adding'}
        onSignIn={() => void handleClaudeSignIn()}
      />
      <ProviderRow
        icon={<OpenAIIcon size={16} />}
        name="Codex"
        description={t(
          'auto.components.feature.wall.agents.orchestration.UsageAccountsCard.6986b36708',
          'Surface rate limits and swap accounts inline.'
        )}
        connected={codexConnection.connected}
        connectionLabel={codexConnection.label}
        isAdding={codexAction === 'adding'}
        onSignIn={() => void handleCodexSignIn()}
      />
    </div>
  )
}
