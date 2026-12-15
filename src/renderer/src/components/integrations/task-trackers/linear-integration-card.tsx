import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AlertCircle, CheckCircle2, LoaderCircle, Unlink } from 'lucide-react'
import { LinearIcon } from '@/components/icons/LinearIcon'
import {
  LinearApiKeyDialog,
  type LinearApiKeyDialogHost
} from '@/components/integrations/task-trackers/linear-api-key-dialog'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import { LinearAgentSkillInstallCta } from '../../skills/setup/linear-agent-skill-install-cta'
import { useScopeServerName } from '../../provider-accounts/use-provider-host-scope'
import {
  getIntegrationHostScope,
  getProviderAccountScope
} from '../../provider-accounts/provider-account-scope'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { LinearConnectionStatus } from '../../../../../shared/linear/workspace-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import {
  isSameHost,
  NO_PICKED_HOST,
  type IntegrationCardConnection
} from './integration-card-connection'
import { usePickedHostLinearConnection } from './task-tracker-host-adapters'
import { ProviderHostScopeControl } from '../../provider-accounts/ProviderHostScopeControl'
import { LINEAR_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type VerificationResult = { state: 'ok' | 'error'; error?: string }
type LinearCardConnection = IntegrationCardConnection<
  LinearConnectionStatus,
  string,
  string,
  LinearApiKeyDialogHost
>

/** Linear access on the host the Settings Host menu names, or the default host when omitted. */
export function useScopedLinearConnection(hostScope?: SettingsHostScope): LinearCardConnection {
  const settings = useAppStoreKey('settings')
  const defaultHost = defaultScopeHost(settings)
  const picked = hostScope?.target
  // The default host's Linear access is the app's own (Tasks shows it), so picking that host
  // changes it exactly as before; only another host needs its own reads and writes.
  const pickedIsDefault = !picked || (hostScope.available && isSameHost(picked, defaultHost))
  const ofDefault = useDefaultHostLinearConnection(defaultHost, hostScope !== undefined)
  const ofPicked = usePickedHostLinearConnection(pickedIsDefault ? NO_PICKED_HOST : hostScope)
  return pickedIsDefault ? ofDefault : ofPicked
}

/** `hostScope`: the host the Settings Host menu names owns the card; without it, the default host does. */
export function LinearIntegrationCard({
  hostScope
}: {
  hostScope?: SettingsHostScope
}): React.JSX.Element {
  const connection = useScopedLinearConnection(hostScope)
  // One view for both owners: crossing between them must not remount the card's other rows.
  return <LinearIntegrationCardView connection={connection} hostScope={hostScope} />
}

function useDefaultHostLinearConnection(
  defaultHost: RuntimeClientTarget,
  followsHostPicker: boolean
): LinearCardConnection {
  const linearStatus = useAppStoreKey('linearStatus')
  const linearStatusChecked = useAppStoreKey('linearStatusChecked')
  const linearStatusContextKey = useAppStoreKey('linearStatusContextKey')
  const disconnectLinearWorkspace = appStoreActions.disconnectLinearWorkspace
  const checkLinearConnection = appStoreActions.checkLinearConnection
  const testLinearConnection = appStoreActions.testLinearConnection
  const providerRuntimeContextKey = useEnvironmentRuntimeContextKey(
    defaultHost.kind === 'environment' ? defaultHost.environmentId : null
  )
  const contextMatches = linearStatusContextKey === providerRuntimeContextKey
  const t = useTranslate()
  // One name lookup serves both wordings of the scope row.
  const serverName = useScopeServerName(defaultHost)
  return {
    hostKey: 'default',
    remote: defaultHost.kind === 'environment',
    status: linearStatus,
    checking: !contextMatches || !linearStatusChecked,
    connected: contextMatches && linearStatus.connected,
    scope: followsHostPicker
      ? getIntegrationHostScope(defaultHost, serverName, t)
      : getProviderAccountScope(defaultHost, serverName, t),
    followsHostPicker,
    unreachableNote: null,
    writeBlockedNote: null,
    recheck: () => void checkLinearConnection(true),
    test: testLinearConnection,
    disconnect: disconnectLinearWorkspace
  }
}

function LinearIntegrationCardView({
  connection,
  hostScope
}: {
  connection: LinearCardConnection
  hostScope?: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const mountedRef = useMountedRef()
  const {
    status: linearStatus,
    checking,
    connected,
    unreachableNote,
    writeBlockedNote
  } = connection

  const [dialogOpen, setDialogOpen] = useState(false)
  const [testingWorkspaceId, setTestingWorkspaceId] = useState<string | null>(null)
  const [testResultByWorkspace, setTestResultByWorkspace] = useState<
    Record<string, VerificationResult>
  >({})
  const { hostKey } = connection
  const [shownHostKey, setShownHostKey] = useState(hostKey)
  if (shownHostKey !== hostKey) {
    setShownHostKey(hostKey)
    setDialogOpen(false)
    setTestingWorkspaceId(null)
    setTestResultByWorkspace({})
  }
  // An answer started before a host switch must not mark the card shown now, even for the same host.
  const hostVisit = useRef(0)
  useLayoutEffect(() => {
    const visits = hostVisit
    return () => void (visits.current += 1)
  }, [hostKey])

  const workspaces = linearStatus.workspaces ?? []
  const subordinateRowClass = useIntegrationSubordinateRowClass(
    'flex flex-wrap items-center gap-x-3 gap-y-2'
  )

  const handleDisconnect = async (workspaceId: string): Promise<void> => {
    const visit = hostVisit.current
    const shown = (): boolean => mountedRef.current && hostVisit.current === visit
    try {
      await connection.disconnect(workspaceId)
    } catch (error) {
      if (!shown()) {
        return
      }
      toast.error(
        t('components.integrations.linear.disconnectFailed', "Couldn't disconnect Linear."),
        { description: errorMessage(error) }
      )
    }
    if (shown()) {
      setTestResultByWorkspace({})
    }
  }

  // Decrypt Linear keys only on explicit verification to avoid surprise keychain prompts.
  const handleTest = async (workspaceId: string): Promise<void> => {
    const visit = hostVisit.current
    setTestingWorkspaceId(workspaceId)
    setTestResultByWorkspace((prev) => {
      const next = { ...prev }
      delete next[workspaceId]
      return next
    })
    const result = await connection.test(workspaceId)
    if (!mountedRef.current || hostVisit.current !== visit) {
      return
    }
    setTestResultByWorkspace((prev) => ({
      ...prev,
      [workspaceId]: result.ok
        ? { state: 'ok' }
        : { state: 'error', error: taskProviderErrorMessage(result) }
    }))
    setTestingWorkspaceId(null)
  }

  return (
    <IntegrationCardShell
      settingsSectionId={LINEAR_INTEGRATION_SECTION_ID}
      icon={<LinearIcon className="size-5" />}
      name="Linear"
      description={
        connected
          ? t(
              workspaces.length === 1
                ? 'auto.components.settings.task.tracker.integration.cards.connectedWorkspaceSingular'
                : 'auto.components.settings.task.tracker.integration.cards.connectedWorkspacePlural',
              workspaces.length === 1
                ? '{{count}} workspace connected'
                : '{{count}} workspaces connected',
              { count: workspaces.length }
            )
          : unreachableNote
            ? unreachableNote
            : checking
              ? t(
                  'auto.components.settings.task.tracker.integration.cards.fe9231215b',
                  'Checking Linear access before showing setup actions.'
                )
              : t(
                  'auto.components.settings.task.tracker.integration.cards.eae4a9f16b',
                  'Add Linear access to browse and link issues.'
                )
      }
      checking={checking}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={
        connected
          ? t(
              'auto.components.settings.task.tracker.integration.cards.statusConnected',
              'Connected'
            )
          : unreachableNote
            ? t('components.integrations.statusUnavailable', 'Unavailable')
            : t(
                'auto.components.settings.task.tracker.integration.cards.statusNotConnected',
                'Not connected'
              )
      }
      actions={
        !checking && !unreachableNote ? (
          <Button
            variant={connected ? 'outline' : 'default'}
            size="sm"
            disabled={writeBlockedNote !== null}
            onClick={() => setDialogOpen(true)}
          >
            {connected
              ? t(
                  'auto.components.settings.task.tracker.integration.cards.622c224082',
                  'Add workspace access'
                )
              : t(
                  'auto.components.settings.task.tracker.integration.cards.1a12e33fe5',
                  'Add Linear access'
                )}
          </Button>
        ) : null
      }
    >
      <IntegrationCardDetails>
        <ProviderAccountScopeRow
          scope={connection.scope}
          followsHostPicker={connection.followsHostPicker}
        />
        {writeBlockedNote ? (
          <p className="text-xs text-muted-foreground">{writeBlockedNote}</p>
        ) : null}
        <UnsealedCredentialNotice
          protection={linearStatus.credentialProtection ?? null}
          credentialName={t(
            'auto.components.settings.task.tracker.integration.cards.linearTokenName',
            'Your Linear API token'
          )}
        />
        {connected ? (
          <div className="space-y-2">
            {workspaces.map((workspace) => {
              const testResult = testResultByWorkspace[workspace.id]
              const testing = testingWorkspaceId === workspace.id
              return (
                <div key={workspace.id} className={subordinateRowClass}>
                  <div className="min-w-0 grow basis-48">
                    <p className="wrap-anywhere text-sm font-medium text-foreground">
                      {workspace.organizationName}
                    </p>
                    <p className="wrap-anywhere text-xs text-muted-foreground">
                      {workspace.displayName}
                      {workspace.email ? ` · ${workspace.email}` : ''}
                    </p>
                  </div>
                  <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-3">
                    {' '}
                    {testResult?.state === 'ok' ? (
                      <span className="flex shrink-0 items-center gap-1 text-xs text-status-success">
                        <CheckCircle2 className="size-3.5" />
                        {t(
                          'auto.components.settings.task.tracker.integration.cards.a2c0015fb8',
                          'Verified'
                        )}
                      </span>
                    ) : null}
                    {testResult?.state === 'error' ? (
                      <span className="flex min-w-0 max-w-[220px] shrink items-center gap-1 truncate text-xs text-destructive">
                        <AlertCircle className="size-3.5 shrink-0" />
                        <span className="truncate">{testResult.error}</span>
                      </span>
                    ) : null}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleTest(workspace.id)}
                      disabled={testing || writeBlockedNote !== null}
                    >
                      {testing ? (
                        <>
                          <LoaderCircle className="size-3.5 mr-1.5 animate-spin" />
                          {t(
                            'auto.components.settings.task.tracker.integration.cards.3e7c10d286',
                            'Testing...'
                          )}
                        </>
                      ) : (
                        t(
                          'auto.components.settings.task.tracker.integration.cards.c24e56c532',
                          'Test'
                        )
                      )}
                    </Button>
                    <button
                      disabled={writeBlockedNote !== null}
                      onClick={() => void handleDisconnect(workspace.id)}
                      aria-label={t(
                        'auto.components.settings.task.tracker.integration.cards.dd3529015d',
                        'Disconnect {{value0}}',
                        { value0: workspace.organizationName }
                      )}
                      className="rounded-md p-1 text-muted-foreground/50 transition-colors hover:text-destructive disabled:pointer-events-none disabled:opacity-40"
                    >
                      <Unlink className="size-3.5" />
                    </button>
                  </div>
                </div>
              )
            })}
            <p className="text-[11px] text-muted-foreground/70">
              {t(
                'auto.components.settings.task.tracker.integration.cards.6224fe9d34',
                'Each connected Linear workspace has one key stored by the active runtime. Full-access keys can cover all teams the key owner can access; restricted keys can be replaced any time.'
              )}
            </p>
          </div>
        ) : !checking ? (
          <>
            {unreachableNote ? null : (
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.task.tracker.integration.cards.cef18762a2',
                  'Add access with a Personal API key from your Linear settings. Full-access keys can see every team the key owner can reach.'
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
        <LinearAgentSkillInstallCta settings={settings} hostScope={hostScope} />
      </IntegrationCardDetails>

      <LinearApiKeyDialog
        // A typed key and a pending answer belong to the host the dialog was opened for.
        key={hostKey}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        connectLabel={t(
          'auto.components.settings.task.tracker.integration.cards.1a12e33fe5',
          'Add Linear access'
        )}
        host={connection.dialogHost}
        onConnected={() => setTestResultByWorkspace({})}
        overlayClassName="z-[110]"
        contentClassName="z-[120]"
      />
    </IntegrationCardShell>
  )
}

function ProviderAccountScopeRow({
  scope,
  followsHostPicker
}: {
  scope: LinearCardConnection['scope']
  followsHostPicker: boolean
}) {
  const t = useTranslate()
  const subordinateRowClass = useIntegrationSubordinateRowClass('text-xs')

  return (
    <ProviderHostScopeControl
      labelPrefix={t(
        'auto.components.settings.task.tracker.integration.cards.account_scope_prefix',
        'Account scope'
      )}
      scope={scope}
      followsHostPicker={followsHostPicker}
      className={subordinateRowClass}
    />
  )
}
