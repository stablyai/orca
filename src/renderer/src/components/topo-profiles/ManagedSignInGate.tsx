import { useEffect, useState } from 'react'
import { AlertTriangle, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { TopoManagedAuthGateState } from '../../../../shared/topo-profiles/topo-managed-policy'
import { isManagedAuthBlocked } from '../../../../shared/topo-profiles/topo-managed-auth-gate'
import { TopoSignInButton, TopoSignInWaitNotice } from './TopoSignInProgress'
import { ManagedSignInGateStatusError } from './ManagedSignInGateStatusError'
import { appStoreActions } from '@/store/actions'

function gateHeading(
  gate: TopoManagedAuthGateState,
  t: ReturnType<typeof useTranslate>
): { title: string; description: string } {
  switch (gate.reason) {
    case 'policy-invalid':
      return {
        title: t('auto.components.ManagedSignInGate.invalidTitle', 'Organization policy error'),
        description: t(
          'auto.components.ManagedSignInGate.invalidDescription',
          'This device has an invalid Topo managed configuration. Contact your IT administrator to fix the policy.'
        )
      }
    case 'org-switch-required':
      return {
        title: t(
          'auto.components.ManagedSignInGate.orgSwitchTitle',
          'Switch to an approved organization'
        ),
        description: t(
          'auto.components.ManagedSignInGate.orgSwitchDescription',
          'Your active organization is not approved for this device. Switch to an approved organization to continue.'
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
          'Topo needs to confirm your organization session online. Connect to the internet and refresh or sign in again.'
        )
      }
    case 'sign-in-required':
    case undefined:
      return {
        title: t('auto.components.ManagedSignInGate.signInTitle', 'Sign in to use Topo'),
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
<<<<<<< HEAD:src/renderer/src/components/topo-profiles/ManagedSignInGate.tsx
  const authStatus = useAppStore((state) => state.topoProfileAuthStatus)
  const authStatusError = useAppStore((state) => state.topoProfileAuthStatusError)
  const fetchAuthStatus = useAppStore((state) => state.fetchTopoProfileAuthStatus)
  const refreshAuth = useAppStore((state) => state.refreshCurrentTopoProfileAuth)
  const selectOrg = useAppStore((state) => state.selectTopoProfileOrg)
  const signOut = useAppStore((state) => state.signOutCurrentTopoProfile)
=======
  const authStatus = useAppStore((state) => state.orcaProfileAuthStatus)
  const authStatusError = useAppStore((state) => state.orcaProfileAuthStatusError)
  const fetchAuthStatus = appStoreActions.fetchOrcaProfileAuthStatus
  const refreshAuth = appStoreActions.refreshCurrentOrcaProfileAuth
  const selectOrg = appStoreActions.selectOrcaProfileOrg
  const signOut = appStoreActions.signOutCurrentOrcaProfile
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/renderer/src/components/orca-profiles/ManagedSignInGate.tsx
  const [retryingStatus, setRetryingStatus] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [switchingOrg, setSwitchingOrg] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => {
    if (authStatus === null) {
      void fetchAuthStatus()
    }
  }, [authStatus, fetchAuthStatus])

  if (authStatus === null && window.api.topoProfiles?.initialManagedDevice === true) {
    if (authStatusError) {
      return (
        <ManagedSignInGateStatusError
          contained={contained}
          error={authStatusError}
          retrying={retryingStatus}
          onRetry={() => {
            setRetryingStatus(true)
            void fetchAuthStatus().finally(() => {
              setRetryingStatus(false)
            })
          }}
        />
      )
    }
    return (
      <SecuritySurface>
        <div
          aria-busy="true"
          data-testid="managed-signin-gate-loading"
          className={`${contained ? 'absolute' : 'fixed'} inset-0 z-[120] bg-background`}
        />
      </SecuritySurface>
    )
  }

  if (!isManagedAuthBlocked(authStatus) || !authStatus?.managedGate) {
    return null
  }

  const gate = authStatus.managedGate
  const { title, description } = gateHeading(gate, t)
  const isInvalidPolicy = gate.reason === 'policy-invalid'
  const isOfflineExpired = gate.reason === 'offline-grace-expired'
  const isOrgSwitch = gate.reason === 'org-switch-required' && Boolean(gate.suggestedOrgId)
  const isOrgMismatch = gate.reason === 'org-mismatch'
  const suggestedOrgName =
    gate.suggestedOrgId &&
    authStatus.organizations?.find((org) => org.orgId === gate.suggestedOrgId)?.name
  const inlineError =
    isInvalidPolicy && gate.error ? gate.error : (authStatus.credentialError ?? undefined)

  const handleRefresh = (): void => {
    setRefreshing(true)
    void refreshAuth().finally(() => {
      setRefreshing(false)
    })
  }

  const handleSwitchOrg = (): void => {
    const targetOrgId = gate.suggestedOrgId
    if (!targetOrgId) {
      return
    }
    setSwitchingOrg(true)
    void selectOrg(targetOrgId).finally(() => {
      setSwitchingOrg(false)
    })
  }

  const handleSignOut = (): void => {
    setSigningOut(true)
    void signOut().finally(() => {
      setSigningOut(false)
    })
  }

  return (
    <SecuritySurface>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="managed-signin-gate-title"
        data-testid="managed-signin-gate"
        className={`${contained ? 'absolute' : 'fixed'} inset-0 z-[120] flex flex-col bg-background text-foreground`}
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

            {(isOrgMismatch || isOrgSwitch) && authStatus.cloud?.email ? (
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
                      <Button type="button" disabled={refreshing} onClick={handleRefresh}>
                        {refreshing ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <RefreshCw className="size-4" />
                        )}
                        {t('auto.components.ManagedSignInGate.refreshSession', 'Refresh session')}
                      </Button>
                      <TopoSignInButton variant="secondary" disabled={!authStatus.configured}>
                        {t('auto.components.ManagedSignInGate.signInAgain', 'Sign in again')}
                      </TopoSignInButton>
                    </>
                  ) : isOrgSwitch ? (
                    <>
                      <Button type="button" disabled={switchingOrg} onClick={handleSwitchOrg}>
                        {switchingOrg ? <Loader2 className="size-4 animate-spin" /> : null}
                        {suggestedOrgName
                          ? t(
                              'auto.components.ManagedSignInGate.switchToNamedOrg',
                              'Switch to {{org}}',
                              { org: suggestedOrgName }
                            )
                          : t('auto.components.ManagedSignInGate.switchOrg', 'Switch organization')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={signingOut}
                        onClick={handleSignOut}
                      >
                        {t('auto.components.ManagedSignInGate.signOut', 'Sign out')}
                      </Button>
                    </>
                  ) : (
                    <>
                      <TopoSignInButton disabled={!authStatus.configured}>
                        {t(
                          'auto.components.ManagedSignInGate.signInAction',
                          'Sign in with your organization'
                        )}
                      </TopoSignInButton>
                      {isOrgMismatch ? (
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={signingOut}
                          onClick={handleSignOut}
                        >
                          {t('auto.components.ManagedSignInGate.signOut', 'Sign out')}
                        </Button>
                      ) : null}
                    </>
                  )}
                </div>
                <TopoSignInWaitNotice />
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </SecuritySurface>
  )
}
