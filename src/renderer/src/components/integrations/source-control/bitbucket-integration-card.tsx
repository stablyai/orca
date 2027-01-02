import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { useLayoutEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { BitbucketIcon } from '../../icons/BitbucketIcon'
import type {
  BitbucketConnectArgs,
  BitbucketConnectResult,
  BitbucketConnectionStatus
} from '#shared/bitbucket/bitbucket-credentials'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { useMountedRef } from '@/hooks/useMountedRef'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import {
  usePreflightCardStatuses,
  type PreflightCardStatuses,
  type ReviewProviderCardProps
} from './source-control-preflight-card-status'
import { tokenProviderStatusLabel } from './token-source-control-status'
import { BitbucketCredentialsDialog } from './bitbucket-credentials-dialog'
import { BitbucketCardNote } from './bitbucket-card-note'
import { BitbucketConnectedAccountRow } from './bitbucket-connected-account-row'
import { bitbucketCredentialSummary } from './bitbucket-credential-summary'
import { useStoredBitbucketConnection } from './use-stored-bitbucket-connection'
import { RecheckButton } from './cli-source-control-integration-cards'
import { useTranslate } from '@/i18n/use-translate'
import {
  bitbucketDisconnect,
  BitbucketCredentialsHostOutdatedError
} from '@/runtime/source-control/bitbucket/runtime-bitbucket-credentials-client'
import { usePreflightHostScope } from './preflight-host-scope'
import { ProviderHostScopeControl } from '../../provider-accounts/ProviderHostScopeControl'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useHostIntegrationConnection } from '../task-trackers/use-host-integration-connection'
import { BITBUCKET_ADAPTER } from './source-control-host-adapters'

const API_TOKEN_DOCS_URL = 'https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/'

export function BitbucketIntegrationCard({
  hostScope,
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const card = usePreflightCardStatuses('bitbucket', pickedPreflight)
  const target = card.host?.target ?? null
  if (hostScope?.target.kind === 'environment') {
    return <PickedBitbucketIntegrationCard card={card} hostScope={hostScope} />
  }
  const hostKey = !target
    ? 'pending'
    : target.kind === 'environment'
      ? `environment:${target.environmentId}`
      : 'local'
  return <StoreBitbucketIntegrationCard key={hostKey} card={card} hostScope={hostScope} />
}

function PickedBitbucketIntegrationCard({
  card,
  hostScope
}: {
  card: PreflightCardStatuses
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const host = useHostIntegrationConnection(hostScope, BITBUCKET_ADAPTER)
  const { status } = host
  const outdated = status instanceof BitbucketCredentialsHostOutdatedError
  return (
    <BitbucketHostIntegrationCard
      key={hostScope.available ? host.hostKey : 'unavailable'}
      card={card}
      hostScope={hostScope}
      target={hostScope.target}
      connection={outdated ? null : status}
      connectionLoadError={outdated ? status.message : null}
      unreachableNote={host.unreachableNote ?? card.unreachableNote}
      writeBlockedNote={host.writeBlockedNote}
      checking={host.checking}
      rechecking={host.rechecking}
      connect={host.connect}
      disconnect={() => host.disconnect()}
      reloadConnection={host.recheck}
    />
  )
}

function StoreBitbucketIntegrationCard({
  card,
  hostScope
}: {
  card: PreflightCardStatuses
  hostScope?: SettingsHostScope
}): React.JSX.Element {
  // The card's key pins the host whose preflight supplied its status.
  const [target] = useState(card.host?.target ?? null)
  const { connection, connectionLoadError, loadConnection } = useStoredBitbucketConnection(target)

  return (
    <BitbucketHostIntegrationCard
      card={card}
      hostScope={hostScope}
      target={target}
      connection={connection}
      connectionLoadError={connectionLoadError}
      unreachableNote={card.unreachableNote}
      disconnect={() => (target ? bitbucketDisconnect(target) : Promise.resolve())}
      reloadConnection={loadConnection}
    />
  )
}

function BitbucketHostIntegrationCard({
  card,
  hostScope,
  target,
  connection,
  connectionLoadError,
  unreachableNote,
  writeBlockedNote,
  checking,
  rechecking,
  connect,
  disconnect,
  reloadConnection
}: {
  card: PreflightCardStatuses
  hostScope?: SettingsHostScope
  target: RuntimeClientTarget | null
  connection: BitbucketConnectionStatus | null
  connectionLoadError: string | null
  unreachableNote?: React.ReactNode
  writeBlockedNote?: React.ReactNode
  checking?: boolean
  rechecking?: boolean
  connect?: (args: BitbucketConnectArgs) => Promise<BitbucketConnectResult>
  disconnect: () => Promise<void>
  reloadConnection: () => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const accountScope = usePreflightHostScope(
    card.host,
    { kind: 'local' },
    t(
      'auto.components.settings.bitbucket.integration.card.scopeFollowsWorkspace',
      'Checked on the host that runs the open workspace. Credentials saved here are stored on that host.'
    )
  )
  const { statuses, unavailable, refresh, refreshAfterWrite = refresh } = card
  const status =
    unavailable || unreachableNote
      ? 'unavailable'
      : checking
        ? 'checking'
        : statuses.bitbucketStatus
  const connected = status === 'connected'
  const mountedRef = useMountedRef()
  const accountScopeRowClass = useIntegrationSubordinateRowClass('text-xs')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [disconnectError, setDisconnectError] = useState<string | null>(null)
  const connectionLoadFailed = connectionLoadError !== null
  const canManage = !unreachableNote && !writeBlockedNote && (!connect || !connectionLoadFailed)
  const currentConnection = connectionLoadFailed ? null : connection
  const credentialStatusKnown = currentConnection !== null
  const envManaged = currentConnection?.source === 'environment'
  const storedCredential = currentConnection?.source === 'stored'
  const account = currentConnection?.account ?? statuses.bitbucketAccount
  const credentialSummary = bitbucketCredentialSummary(currentConnection, t)

  const reloadCardState = (): void => {
    void reloadConnection()
    refresh()
  }

  const reloadAfterWriteRef = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    reloadAfterWriteRef.current = () => {
      if (!connect) {
        void reloadConnection()
      }
      refreshAfterWrite()
    }
  })

  const handleDisconnect = async (): Promise<void> => {
    if (!target) {
      return
    }
    setDisconnecting(true)
    setDisconnectError(null)
    try {
      await disconnect()
    } catch (error) {
      // Surface deletion failures; otherwise disconnect silently repaints as still connected.
      if (mountedRef.current) {
        setDisconnectError(
          readIpcErrorMessage(error) ??
            t(
              'auto.components.settings.bitbucket.integration.card.disconnectFailed',
              'Could not remove the saved Bitbucket credential.'
            )
        )
      }
    } finally {
      if (mountedRef.current) {
        setDisconnecting(false)
        reloadAfterWriteRef.current()
      }
    }
  }

  return (
    <IntegrationCardShell
      icon={<BitbucketIcon className="size-5" />}
      name="Bitbucket"
      description={
        unreachableNote ??
        (connected
          ? account
            ? t(
                'auto.components.settings.token.source.control.integration.cards.ea204f5e03',
                '{{value0}} · Pull requests and build statuses',
                { value0: account }
              )
            : t(
                'auto.components.settings.token.source.control.integration.cards.0fa5629dad',
                'Pull requests and build statuses'
              )
          : t(
              'auto.components.settings.bitbucket.integration.card.description',
              'Pull requests and build statuses for Bitbucket Cloud.'
            ))
      }
      checking={status === 'checking'}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={tokenProviderStatusLabel({ configured: connected, status }, t)}
      actions={
        unreachableNote ? (
          <RecheckButton onClick={hostScope?.available === false ? null : reloadCardState} />
        ) : status !== 'checking' &&
          canManage &&
          !envManaged &&
          (credentialStatusKnown || connectionLoadFailed) ? (
          <Button
            variant={storedCredential ? 'outline' : 'default'}
            size="sm"
            onClick={() => setDialogOpen(true)}
          >
            {connectionLoadFailed
              ? t(
                  'auto.components.settings.bitbucket.integration.card.replaceCredentials',
                  'Manage credentials'
                )
              : storedCredential
                ? t('auto.components.settings.bitbucket.integration.card.edit', 'Edit credentials')
                : t('auto.components.settings.bitbucket.integration.card.connect', 'Connect')}
          </Button>
        ) : null
      }
    >
      <Collapse open={status !== 'checking' && !unreachableNote}>
        <div className="pt-4">
          <IntegrationCardDetails className="mt-0">
            <UnsealedCredentialNotice
              protection={connection?.credentialProtection ?? null}
              credentialName={t(
                'auto.components.settings.bitbucket.integration.card.credentialName',
                'Your Bitbucket credential'
              )}
            />
            {target && !hostScope ? (
              <ProviderHostScopeControl
                labelPrefix={t(
                  'auto.components.settings.bitbucket.integration.card.account_scope_prefix',
                  'Account scope'
                )}
                scope={accountScope}
                className={accountScopeRowClass}
              />
            ) : null}
            {connected ? (
              <BitbucketConnectedAccountRow
                account={account}
                credentialSummary={credentialSummary}
                envManaged={envManaged}
                disconnecting={disconnecting}
                onDisconnect={storedCredential && canManage ? () => void handleDisconnect() : null}
              />
            ) : null}
            {disconnectError ? <p className="text-xs text-destructive">{disconnectError}</p> : null}
            {connectionLoadFailed && !writeBlockedNote ? (
              <p role="alert" className="text-xs text-destructive">
                {connectionLoadError}
              </p>
            ) : null}
            {writeBlockedNote ? (
              <p className="text-xs text-muted-foreground">{writeBlockedNote}</p>
            ) : null}
            {credentialStatusKnown && !writeBlockedNote ? (
              <BitbucketCardNote status={status} storedCredential={storedCredential} />
            ) : null}
            <div className="flex items-center gap-2">
              {!connected ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => window.api.shell.openUrl(API_TOKEN_DOCS_URL)}
                >
                  <ExternalLink className="size-3.5 mr-1.5" />
                  {t(
                    'auto.components.settings.token.source.control.integration.cards.1a9475dace',
                    'Learn more'
                  )}
                </Button>
              ) : null}
              <Button variant="ghost" size="sm" onClick={reloadCardState} disabled={rechecking}>
                {t(
                  'auto.components.settings.token.source.control.integration.cards.793a06e899',
                  'Re-check'
                )}
              </Button>
            </div>
          </IntegrationCardDetails>
        </div>
      </Collapse>

      {target && canManage ? (
        <BitbucketCredentialsDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          initialAuthMode={currentConnection?.authMode}
          initialEmail={currentConnection?.email}
          initialBaseUrl={currentConnection?.baseUrl}
          environmentManaged={envManaged}
          target={target}
          connect={connect}
          onConnected={() => reloadAfterWriteRef.current()}
        />
      ) : null}
    </IntegrationCardShell>
  )
}
