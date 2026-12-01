import { useEffect, useState } from 'react'
import { AlertTriangle, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  isManagedAuthBlocked,
  type OrcaManagedAuthGateState
} from '../../../../shared/orca-profiles/orca-managed-policy'
import { OrcaSignInButton, OrcaSignInWaitNotice } from './OrcaSignInProgress'

function gateHeading(
  gate: OrcaManagedAuthGateState,
  t: ReturnType<typeof useTranslate>
): { title: string; description: string } {
  switch (gate.reason) {
    case 'policy-invalid':
      return {
        title: t('auto.components.ManagedSignInGate.invalidTitle', 'Organization policy error'),
        description: t(
          'auto.components.ManagedSignInGate.invalidDescription',
          'This device has an invalid Orca managed configuration. Contact your IT administrator to fix the policy.'
        )
      }
    case 'org-mismatch':
      return {
        title: t(
          'auto.components.ManagedSignInGate.orgMismatchTitle',
          'Organization account required'
        ),
        description: t(
          'auto.components.ManagedSignInGate.orgMismatchDescription',
          'Your current account is not a member of an organization approved for this device. Sign in with an approved work account.'
        )
      }
    case 'offline-grace-expired':
      return {
        title: t(
          'auto.components.ManagedSignInGate.offlineExpiredTitle',
          'Refresh your organization session'
        ),
        description: t(
          'auto.components.ManagedSignInGate.offlineExpiredDescription',
          'Orca needs to confirm your organization session online. Connect to the internet and refresh or sign in again.'
        )
      }
    case 'sign-in-required':
    case undefined:
      return {
        title: t('auto.components.ManagedSignInGate.signInTitle', 'Sign in to use Orca'),
        description: gate.ssoDomainHint
          ? t(
              'auto.components.ManagedSignInGate.signInDescriptionWithDomain',
              'This device is managed by your organization. Sign in with your {{domain}} account to continue.',
              { domain: gate.ssoDomainHint }
            )
          : t(
              'auto.components.ManagedSignInGate.signInDescription',
              'This device is managed by your organization. Sign in with your work account to continue.'
            )
      }
  }
}

export function ManagedSignInGate({
  contained = false
}: {
  contained?: boolean
} = {}): React.JSX.Element | null {
  const t = useTranslate()
  const authStatus = useAppStore((state) => state.orcaProfileAuthStatus)
  const fetchAuthStatus = useAppStore((state) => state.fetchOrcaProfileAuthStatus)
  const refreshAuth = useAppStore((state) => state.refreshCurrentOrcaProfileAuth)
  const signOut = useAppStore((state) => state.signOutCurrentOrcaProfile)
  const [refreshing, setRefreshing] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => {
    if (authStatus === null) {
      void fetchAuthStatus()
    }
  }, [authStatus, fetchAuthStatus])

  if (!isManagedAuthBlocked(authStatus) || !authStatus?.managedGate) {
    return null
  }

  const gate = authStatus.managedGate
  const { title, description } = gateHeading(gate, t)
  const isInvalidPolicy = gate.reason === 'policy-invalid'
  const isOfflineExpired = gate.reason === 'offline-grace-expired'
  const isOrgMismatch = gate.reason === 'org-mismatch'
  const inlineError =
    isInvalidPolicy && gate.error ? gate.error : (authStatus.credentialError ?? undefined)

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await refreshAuth()
    } finally {
      setRefreshing(false)
    }
  }

  const handleSignOut = async (): Promise<void> => {
    setSigningOut(true)
    try {
      await signOut()
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <SecuritySurface>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="managed-signin-gate-title"
        data-testid="managed-signin-gate"
        className={`${contained ? 'absolute' : 'fixed'} inset-0 z-50 flex flex-col bg-background text-foreground`}
      >
        {/* Keep the top titlebar draggable and clear of macOS traffic lights / window controls. */}
        <div className="h-[var(--app-header-height,36px)] w-full shrink-0 [-webkit-app-region:drag]" />
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="w-full max-w-md space-y-5 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xs">
            <div className="flex items-center justify-between gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                {isInvalidPolicy ? (
                  <AlertTriangle className="size-5 text-destructive" />
                ) : (
                  <ShieldCheck className="size-5" />
                )}
              </div>
              <Badge variant="outline">
                {t('auto.components.ManagedSignInGate.managedBadge', 'Organization managed')}
              </Badge>
            </div>

            <div className="space-y-1.5">
              <h1 id="managed-signin-gate-title" className="text-base font-semibold">
                {title}
              </h1>
              <p className="text-sm leading-5 text-muted-foreground">{description}</p>
            </div>

            {isOrgMismatch && authStatus.cloud?.email ? (
              <p className="rounded-md border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                {t(
                  'auto.components.ManagedSignInGate.signedInAs',
                  'Currently signed in as {{email}}.',
                  { email: authStatus.cloud.email }
                )}
              </p>
            ) : null}

            {inlineError ? (
              <div
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive"
              >
                {inlineError}
              </div>
            ) : null}

            {!isInvalidPolicy ? (
              <div className="space-y-3 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  {isOfflineExpired ? (
                    <>
                      <Button
                        type="button"
                        disabled={refreshing}
                        onClick={() => void handleRefresh()}
                      >
                        {refreshing ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <RefreshCw className="size-4" />
                        )}
                        {t('auto.components.ManagedSignInGate.refreshSession', 'Refresh session')}
                      </Button>
                      <OrcaSignInButton variant="secondary" disabled={!authStatus.configured}>
                        {t('auto.components.ManagedSignInGate.signInAgain', 'Sign in again')}
                      </OrcaSignInButton>
                    </>
                  ) : (
                    <>
                      <OrcaSignInButton disabled={!authStatus.configured}>
                        {t(
                          'auto.components.ManagedSignInGate.signInAction',
                          'Sign in with your organization'
                        )}
                      </OrcaSignInButton>
                      {isOrgMismatch ? (
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={signingOut}
                          onClick={() => void handleSignOut()}
                        >
                          {t('auto.components.ManagedSignInGate.signOut', 'Sign out')}
                        </Button>
                      ) : null}
                    </>
                  )}
                </div>
                <OrcaSignInWaitNotice />
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </SecuritySurface>
  )
}
