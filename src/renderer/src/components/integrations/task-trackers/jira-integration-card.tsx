import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AlertCircle, CheckCircle2, LoaderCircle, Unlink } from 'lucide-react'
import {
  JiraConnectDialog,
  type JiraConnectDialogHost
} from '@/components/integrations/task-trackers/jira-connect-dialog'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  getProviderRuntimeContextKey,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import { recomputeOn } from '@/lib/recompute-on'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store/index'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import { useScopeServerName } from '../../provider-accounts/use-provider-host-scope'
import {
  getIntegrationHostScope,
  getProviderAccountScope
} from '../../provider-accounts/provider-account-scope'
import { ProviderHostScopeControl } from '../../provider-accounts/ProviderHostScopeControl'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { JiraConnectionStatus } from '../../../../../shared/jira/jira-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import {
  isSameHost,
  NO_PICKED_HOST,
  type IntegrationCardConnection
} from './integration-card-connection'
import { usePickedHostJiraConnection } from './task-tracker-host-adapters'
import { JIRA_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'
import { useTranslate } from '@/i18n/use-translate'
import { getJiraSiteLabel } from '../../../../../shared/jira/jira-site-label'
import { appStoreActions } from '@/store/actions'

type VerificationResult = { state: 'ok' | 'error'; error?: string }
type JiraCardConnection = IntegrationCardConnection<
  JiraConnectionStatus,
  string,
  string | undefined,
  JiraConnectDialogHost
>

/** `hostScope`: the host the Settings Host menu names owns the card; without it, the default host does. */
export function JiraIntegrationCard({
  hostScope
}: {
  hostScope?: SettingsHostScope
}): React.JSX.Element {
  const settings = useAppStore((s) => s.settings)
  const defaultHost = defaultScopeHost(settings)
  const picked = hostScope?.target
  // The default host's Jira access is the app's own (Tasks shows it), so picking that host
  // changes it exactly as before; only another host needs its own reads and writes.
  const pickedIsDefault = !picked || (hostScope.available && isSameHost(picked, defaultHost))
  const ofDefault = useDefaultHostJiraConnection(defaultHost, hostScope !== undefined)
  const ofPicked = usePickedHostJiraConnection(pickedIsDefault ? NO_PICKED_HOST : hostScope)
  return <JiraIntegrationCardView connection={pickedIsDefault ? ofDefault : ofPicked} />
}

function useDefaultHostJiraConnection(
  defaultHost: RuntimeClientTarget,
  followsHostPicker: boolean
): JiraCardConnection {
  const jiraStatus = useAppStore((s) => s.jiraStatus)
  const jiraStatusChecked = useAppStore((s) => s.jiraStatusChecked)
  const jiraStatusContextKey = useAppStore((s) => s.jiraStatusContextKey)
  const checkJiraConnection = appStoreActions.checkJiraConnection
  const disconnectJira = appStoreActions.disconnectJira
  const testJiraConnection = appStoreActions.testJiraConnection
  const settings = useAppStore((s) => s.settings)
  const providerRuntimeSessionGeneration = useProviderRuntimeSessionGeneration()
  const providerRuntimeContextKey = recomputeOn([providerRuntimeSessionGeneration], () =>
    getProviderRuntimeContextKey(settings)
  )
  const contextMatches = jiraStatusContextKey === providerRuntimeContextKey
  const t = useTranslate()
  const serverName = useScopeServerName(defaultHost)
  return {
    hostKey: 'default',
    remote: defaultHost.kind === 'environment',
    status: jiraStatus,
    checking: !contextMatches || !jiraStatusChecked,
    connected: contextMatches && jiraStatus.connected,
    scope: followsHostPicker
      ? getIntegrationHostScope(defaultHost, serverName, t)
      : getProviderAccountScope(defaultHost, serverName, t),
    followsHostPicker,
    unreachableNote: null,
    writeBlockedNote: null,
    recheck: () => void checkJiraConnection(),
    test: testJiraConnection,
    disconnect: disconnectJira
  }
}

function JiraIntegrationCardView({
  connection
}: {
  connection: JiraCardConnection
}): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const { status: jiraStatus, checking, connected, unreachableNote, writeBlockedNote } = connection

  const [dialogOpen, setDialogOpen] = useState(false)
  const [testingSiteId, setTestingSiteId] = useState<string | null>(null)
  const [testResultBySite, setTestResultBySite] = useState<Record<string, VerificationResult>>({})
  const { hostKey } = connection
  const [shownHostKey, setShownHostKey] = useState(hostKey)
  if (shownHostKey !== hostKey) {
    setShownHostKey(hostKey)
    setDialogOpen(false)
    setTestingSiteId(null)
    setTestResultBySite({})
  }
  const hostVisit = useRef(0)
  useLayoutEffect(() => {
    const visits = hostVisit
    return () => void (visits.current += 1)
  }, [hostKey])

  const sites = jiraStatus.sites ?? []
  const siteCount = sites.length || (connected ? 1 : 0)
  const credentialCopy = connection.remote
    ? t(
        'auto.components.settings.task.tracker.integration.cards.2d60ec7921',
        'Connect a Jira Cloud site with an API token, or a self-hosted Jira with a personal access token or username and password. Credentials are sent to the selected remote runtime and stored there with runtime-supported encryption.'
      )
    : t(
        'auto.components.settings.task.tracker.integration.cards.977e360b71',
        'Connect a Jira Cloud site with an API token, or a self-hosted Jira with a personal access token or username and password. Credentials are stored locally and encrypted when local runtime storage supports it.'
      )
  const subordinateRowClass = useIntegrationSubordinateRowClass(
    'flex flex-wrap items-center gap-x-3 gap-y-2'
  )
  const accountScopeRowClass = useIntegrationSubordinateRowClass('text-xs')

  const handleDisconnect = async (siteId?: string): Promise<void> => {
    const visit = hostVisit.current
    const shown = (): boolean => mountedRef.current && hostVisit.current === visit
    try {
      await connection.disconnect(siteId)
    } catch (error) {
      if (!shown()) {
        return
      }
      toast.error(t('components.integrations.jira.disconnectFailed', "Couldn't disconnect Jira."), {
        description: errorMessage(error)
      })
    }
    if (shown()) {
      setTestResultBySite({})
    }
  }

  const handleTest = async (siteId: string): Promise<void> => {
    const visit = hostVisit.current
    setTestingSiteId(siteId)
    setTestResultBySite((prev) => {
      const next = { ...prev }
      delete next[siteId]
      return next
    })
    const result = await connection.test(siteId)
    if (!mountedRef.current || hostVisit.current !== visit) {
      return
    }
    setTestResultBySite((prev) => ({
      ...prev,
      [siteId]: result.ok
        ? { state: 'ok' }
        : { state: 'error', error: taskProviderErrorMessage(result) }
    }))
    setTestingSiteId(null)
  }

  return (
    <IntegrationCardShell
      settingsSectionId={JIRA_INTEGRATION_SECTION_ID}
      icon={<JiraIcon className="size-5" />}
      name="Jira"
      description={
        connected
          ? t(
              siteCount === 1
                ? 'auto.components.settings.task.tracker.integration.cards.connectedSiteSingular'
                : 'auto.components.settings.task.tracker.integration.cards.connectedSitePlural',
              siteCount === 1 ? '{{count}} site connected' : '{{count}} sites connected',
              { count: siteCount }
            )
          : unreachableNote
            ? unreachableNote
            : checking
              ? t(
                  'auto.components.settings.task.tracker.integration.cards.a1093a06c7',
                  'Checking Jira access before showing setup actions.'
                )
              : t(
                  'auto.components.settings.task.tracker.integration.cards.7ca5ffffdb',
                  'Browse, create, and start work from Jira Cloud issues.'
                )
      }
      checking={checking}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={
        connected
          ? t('auto.components.settings.jira.integration.card.statusConnected', 'Connected')
          : unreachableNote
            ? t('components.integrations.statusUnavailable', 'Unavailable')
            : t(
                'auto.components.settings.jira.integration.card.statusNotConnected',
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
                  'auto.components.settings.task.tracker.integration.cards.60996beda6',
                  'Add Jira site'
                )
              : t(
                  'auto.components.settings.task.tracker.integration.cards.e2ff968276',
                  'Connect Jira'
                )}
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
          protection={jiraStatus.credentialProtection ?? null}
          credentialName={t(
            'auto.components.settings.jira.integration.card.jiraTokenName',
            'Your Jira API token'
          )}
        />
        {connected && sites.length > 0 ? (
          <div className="space-y-2">
            {sites.map((site) => {
              const testResult = testResultBySite[site.id]
              const testing = testingSiteId === site.id
              return (
                <div key={site.id} className={subordinateRowClass}>
                  <div className="min-w-0 grow basis-48">
                    <p className="wrap-anywhere text-sm font-medium text-foreground">
                      {site.displayName}
                    </p>
                    <p className="wrap-anywhere text-xs text-muted-foreground">
                      {site.siteUrl}
                      {site.email ? ` · ${site.email}` : ''}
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
                      onClick={() => void handleTest(site.id)}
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
                      onClick={() => void handleDisconnect(site.id)}
                      aria-label={t(
                        'auto.components.settings.task.tracker.integration.cards.dd3529015d',
                        'Disconnect {{value0}}',
                        { value0: getJiraSiteLabel(site) }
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
                'auto.components.settings.task.tracker.integration.cards.8c20e76308',
                'Each connected Jira site has one token stored by the active runtime.'
              )}
            </p>
          </div>
        ) : connected ? (
          <>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.task.tracker.integration.cards.8b2408a8e5',
                'Jira is connected for this runtime. Re-check if the connected site list looks stale.'
              )}
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={connection.rechecking}
                onClick={connection.recheck}
              >
                {t(
                  'auto.components.settings.task.tracker.integration.cards.c90f2ef419',
                  'Re-check'
                )}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={writeBlockedNote !== null}
                onClick={() => void handleDisconnect()}
              >
                {t(
                  'auto.components.settings.task.tracker.integration.cards.disconnect_all',
                  'Disconnect'
                )}
              </Button>
            </div>
          </>
        ) : !checking ? (
          <>
            {unreachableNote ? null : (
              <p className="text-xs text-muted-foreground">{credentialCopy}</p>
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

      <JiraConnectDialog
        // Typed credentials and a pending answer belong to the host the dialog was opened for.
        key={hostKey}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        host={connection.dialogHost}
        onConnected={() => setTestResultBySite({})}
        overlayClassName="z-[110]"
        contentClassName="z-[120]"
      />
    </IntegrationCardShell>
  )
}
