import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Unlink } from 'lucide-react'
import { ItsaplanConnectDialog } from '@/components/itsaplan-connect-dialog'
import { ItsaplanIcon } from '@/components/icons/ItsaplanIcon'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  getProviderRuntimeContextKey,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import { recomputeOn } from '@/lib/recompute-on'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { createItsaplanClientForTarget } from '@/runtime/itsaplan/runtime-itsaplan-client'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { useScopeServerName } from '../../provider-accounts/use-provider-host-scope'
import {
  getIntegrationHostScope,
  getProviderAccountScope
} from '../../provider-accounts/provider-account-scope'
import { ProviderHostScopeControl } from '../../provider-accounts/ProviderHostScopeControl'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import { isSameHost, NO_PICKED_HOST } from './integration-card-connection'
import {
  usePickedHostItsaplanConnection,
  type ItsaplanCardConnection
} from './itsaplan-host-connection'
import { ITSAPLAN_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'
import { useTranslate } from '@/i18n/use-translate'

/** `hostScope`: the host the Settings Host menu names owns the card; without it, the default host does. */
export function ItsaplanIntegrationCard({
  hostScope
}: {
  hostScope?: SettingsHostScope
}): React.JSX.Element {
  const settings = useAppStore((s) => s.settings)
  const defaultHost = defaultScopeHost(settings)
  const picked = hostScope?.target
  // The default host's access is the app's own (Tasks shows it); only another host needs its own reads and writes.
  const pickedIsDefault = !picked || (hostScope.available && isSameHost(picked, defaultHost))
  const ofDefault = useDefaultHostItsaplanConnection(defaultHost, hostScope !== undefined)
  const ofPicked = usePickedHostItsaplanConnection(pickedIsDefault ? NO_PICKED_HOST : hostScope)
  return <ItsaplanIntegrationCardView connection={pickedIsDefault ? ofDefault : ofPicked} />
}

function useDefaultHostItsaplanConnection(
  defaultHost: RuntimeClientTarget,
  followsHostPicker: boolean
): ItsaplanCardConnection {
  const itsaplanStatus = useAppStore((s) => s.itsaplanStatus)
  const itsaplanStatusContextKey = useAppStore((s) => s.itsaplanStatusContextKey)
  const refreshItsaplanStatus = appStoreActions.refreshItsaplanStatus
  const disconnectItsaplan = appStoreActions.disconnectItsaplan
  const settings = useAppStore((s) => s.settings)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const providerRuntimeSessionGeneration = useProviderRuntimeSessionGeneration()
  const providerRuntimeContextKey = recomputeOn([providerRuntimeSessionGeneration], () =>
    getProviderRuntimeContextKey(settings)
  )
  const t = useTranslate()
  const serverName = useScopeServerName(defaultHost)
  const recheck = (): void => {
    setRefreshError(null)
    refreshItsaplanStatus().catch((caught: unknown) => setRefreshError(errorMessage(caught)))
  }
  useEffect(() => {
    if (itsaplanStatus === null) {
      refreshItsaplanStatus().catch((caught: unknown) => setRefreshError(errorMessage(caught)))
    }
  }, [itsaplanStatus, refreshItsaplanStatus])
  const current = itsaplanStatus !== null && itsaplanStatusContextKey === providerRuntimeContextKey
  return {
    hostKey: 'default',
    remote: defaultHost.kind === 'environment',
    status: itsaplanStatus ?? { connected: false, viewer: null, instance: null },
    checking: !current && refreshError === null,
    connected: current && itsaplanStatus.connected,
    scope: followsHostPicker
      ? getIntegrationHostScope(defaultHost, serverName, t)
      : getProviderAccountScope(defaultHost, serverName, t),
    followsHostPicker,
    unreachableNote: refreshError,
    writeBlockedNote: null,
    recheck,
    test: () => createItsaplanClientForTarget(defaultHost).testConnection(),
    disconnect: disconnectItsaplan
  }
}

function ItsaplanIntegrationCardView({
  connection
}: {
  connection: ItsaplanCardConnection
}): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const { status, checking, connected, unreachableNote, writeBlockedNote, hostKey } = connection
  const [dialogOpen, setDialogOpen] = useState(false)
  const [disconnectError, setDisconnectError] = useState<string | null>(null)
  const [shownHostKey, setShownHostKey] = useState(hostKey)
  if (shownHostKey !== hostKey) {
    setShownHostKey(hostKey)
    setDialogOpen(false)
    setDisconnectError(null)
  }
  const hostVisit = useRef(0)
  useLayoutEffect(() => {
    const visits = hostVisit
    return () => void (visits.current += 1)
  }, [hostKey])
  const subordinateRowClass = useIntegrationSubordinateRowClass('flex items-center gap-3')
  const accountScopeRowClass = useIntegrationSubordinateRowClass('text-xs')

  const handleDisconnect = (): void => {
    const visit = hostVisit.current
    setDisconnectError(null)
    connection.disconnect(undefined).catch((caught: unknown) => {
      if (mountedRef.current && hostVisit.current === visit) {
        setDisconnectError(errorMessage(caught))
      }
    })
  }

  return (
    <IntegrationCardShell
      settingsSectionId={ITSAPLAN_INTEGRATION_SECTION_ID}
      icon={<ItsaplanIcon className="size-5" />}
      name={t('components.itsaplanIntegrationCard.name', "It's a Plan")}
      description={
        connected
          ? t('components.itsaplanIntegrationCard.connectedDescription', '1 instance connected')
          : unreachableNote
            ? unreachableNote
            : checking
              ? t(
                  'components.itsaplanIntegrationCard.checking',
                  "Checking It's a Plan access before showing setup actions."
                )
              : t(
                  'components.itsaplanIntegrationCard.description',
                  "Browse and start work from your self-hosted It's a Plan issues."
                )
      }
      checking={checking}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={
        connected
          ? t('components.itsaplanIntegrationCard.statusConnected', 'Connected')
          : unreachableNote
            ? t('components.integrations.statusUnavailable', 'Unavailable')
            : t('components.itsaplanIntegrationCard.statusNotConnected', 'Not connected')
      }
      actions={
        !checking && !unreachableNote && !connected ? (
          <Button
            size="sm"
            disabled={writeBlockedNote !== null}
            onClick={() => setDialogOpen(true)}
          >
            {t('components.itsaplanIntegrationCard.connect', "Connect It's a Plan")}
          </Button>
        ) : null
      }
    >
      <IntegrationCardDetails>
        <ProviderHostScopeControl
          labelPrefix={t(
            'auto.components.settings.task.tracker.integration.cards.account_scope_prefix',
            'Account scope'
          )}
          scope={connection.scope}
          followsHostPicker={connection.followsHostPicker}
          className={accountScopeRowClass}
        />
        {writeBlockedNote ? (
          <p className="text-xs text-muted-foreground">{writeBlockedNote}</p>
        ) : null}
        <UnsealedCredentialNotice
          protection={status.credentialProtection ?? null}
          credentialName={t(
            'components.itsaplanIntegrationCard.credentialName',
            "Your It's a Plan API key"
          )}
        />
        {disconnectError ? (
          <p role="alert" className="text-xs text-destructive">
            {disconnectError}
          </p>
        ) : null}
        {status.credentialError ? (
          <p role="alert" className="text-xs text-destructive">
            {status.credentialError}
          </p>
        ) : null}
        {connected && status.instance ? (
          <div className={subordinateRowClass}>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">
                {status.viewer?.name ?? status.instance.appUrl}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {status.instance.appUrl}
                {status.viewer?.email ? ` · ${status.viewer.email}` : ''}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={writeBlockedNote !== null}
              onClick={handleDisconnect}
            >
              <Unlink className="size-3.5 mr-1.5" />
              {t('components.itsaplanIntegrationCard.disconnect', 'Disconnect')}
            </Button>
          </div>
        ) : !checking ? (
          <>
            {unreachableNote ? null : (
              <p className="text-xs text-muted-foreground">
                {t(
                  'components.itsaplanIntegrationCard.credentialCopy',
                  "Connect a self-hosted It's a Plan with an API key. The key is saved on the Orca runtime that connects to It's a Plan, encrypted when that runtime supports it."
                )}
              </p>
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled={connection.rechecking}
              onClick={connection.recheck}
            >
              {t('auto.components.settings.task.tracker.integration.cards.c90f2ef419', 'Re-check')}
            </Button>
          </>
        ) : null}
      </IntegrationCardDetails>

      <ItsaplanConnectDialog
        // Typed credentials and a pending answer belong to the host the dialog was opened for.
        key={hostKey}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        host={connection.dialogHost}
      />
    </IntegrationCardShell>
  )
}
