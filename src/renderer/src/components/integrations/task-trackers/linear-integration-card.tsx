import {
  taskProviderErrorMessage,
  taskProviderErrorText
} from '@/lib/work-items/task-provider-error-copy'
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
import { Collapse } from '@/components/ui/collapse'
import { SettingsGroupScrollRows } from '@/components/settings/section-layout/SettingsGroup'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  getProviderRuntimeContextKey,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import { recomputeOn } from '@/lib/recompute-on'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import { LinearAgentSkillInstallCta } from '../../skills/setup/linear-agent-skill-install-cta'
import { RecheckButton } from '../source-control/cli-source-control-integration-cards'
import { errorMessage } from '#shared/errors/error-message'
import type { LinearConnectionStatus } from '#shared/linear/workspace-types'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  defaultHostKey,
  isSameHost,
  NO_PICKED_HOST,
  type IntegrationCardConnection
} from './integration-card-connection'
import {
  usePickedHostLinearConnection,
  usePickedIntegrationConnections
} from './task-tracker-host-adapters'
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

/** `hostScope`: the host the Settings Host menu names owns the card; without it, the default host does. */
export function LinearIntegrationCard({
  hostScope,
  pickedConnection
}: {
  hostScope?: SettingsHostScope
  /** Shared picked-host connection from a parent list so status reads are not duplicated. */
  pickedConnection?: LinearCardConnection
}): React.JSX.Element {
  const settings = useAppStoreKey('settings')
  const defaultHost = defaultScopeHost(settings)
  const picked = hostScope?.target
  // The default host's Linear access is the app's own (Tasks shows it), so picking that host
  // changes it exactly as before; only another host needs its own reads and writes.
  const pickedIsDefault = !picked || (hostScope.available && isSameHost(picked, defaultHost))
  const ofDefault = useDefaultHostLinearConnection()
  const ofPicked = usePickedHostLinearConnection(
    pickedIsDefault || pickedConnection ? NO_PICKED_HOST : hostScope
  )
  // One view for both owners: crossing between them must not remount the card's other rows.
  return (
    <LinearIntegrationCardView
      connection={pickedIsDefault ? ofDefault : (pickedConnection ?? ofPicked)}
    />
  )
}

/** The connection the Linear card of this Settings page shows, for the other rows about Linear access. */
export function useShownLinearConnection(): LinearCardConnection {
  const ofDefault = useDefaultHostLinearConnection()
  return usePickedIntegrationConnections().linear ?? ofDefault
}

function useDefaultHostLinearConnection(): LinearCardConnection {
  const linearStatus = useAppStoreKey('linearStatus')
  const linearStatusChecked = useAppStoreKey('linearStatusChecked')
  const linearStatusContextKey = useAppStoreKey('linearStatusContextKey')
  const disconnectLinearWorkspace = appStoreActions.disconnectLinearWorkspace
  const checkLinearConnection = appStoreActions.checkLinearConnection
  const testLinearConnection = appStoreActions.testLinearConnection
  const settings = useAppStoreKey('settings')
  const providerRuntimeSessionGeneration = useProviderRuntimeSessionGeneration()
  const providerRuntimeContextKey = recomputeOn([providerRuntimeSessionGeneration], () =>
    getProviderRuntimeContextKey(settings)
  )
  const contextMatches = linearStatusContextKey === providerRuntimeContextKey
  return {
    hostKey: defaultHostKey(settings),
    status: linearStatus,
    checking: !contextMatches || !linearStatusChecked,
    connected: contextMatches && linearStatus.connected,
    unreachableNote: null,
    writeBlockedNote: null,
    recheck: () => void checkLinearConnection(true),
    test: testLinearConnection,
    disconnect: disconnectLinearWorkspace
  }
}

function LinearIntegrationCardView({
  connection
}: {
  connection: LinearCardConnection
}): React.JSX.Element {
  const t = useTranslate()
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
  const works =
    connected &&
    (!linearStatus.credentialError || workspaces.some((workspace) => !workspace.credentialError))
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

  const details = (
    <Collapse open={!unreachableNote}>
      <div className="pt-4">
        <IntegrationCardDetails className="mt-0">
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
          <Collapse open={connected || !checking}>
            {connected ? (
              <div className="space-y-2">
                <SettingsGroupScrollRows
                  rowCount={workspaces.length}
                  label={t('auto.components.settings.TasksPane.09ae2d7c51', 'Linear')}
                  inset
                  rowsClassName="space-y-2"
                >
                  {workspaces.map((workspace) => {
                    const testResult = testResultByWorkspace[workspace.id]
                    const testing = testingWorkspaceId === workspace.id
                    const accessError = workspace.credentialError
                      ? taskProviderErrorText(workspace.credentialError, undefined, t)
                      : null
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
                          {accessError ? (
                            <p className="wrap-anywhere text-xs text-destructive">{accessError}</p>
                          ) : null}
                        </div>
                        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-3">
                          {' '}
                          {testResult?.state === 'ok' && !accessError ? (
                            <span className="flex shrink-0 items-center gap-1 text-xs text-status-success">
                              <CheckCircle2 className="size-3.5" />
                              {t(
                                'auto.components.settings.task.tracker.integration.cards.a2c0015fb8',
                                'Verified'
                              )}
                            </span>
                          ) : null}
                          {testResult?.state === 'error' && testResult.error !== accessError ? (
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
                </SettingsGroupScrollRows>
              </div>
            ) : (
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
            )}
          </Collapse>
          <LinearAgentSkillInstallCta />
        </IntegrationCardDetails>
      </div>
    </Collapse>
  )

  return (
    <IntegrationCardShell
      settingsSectionId={LINEAR_INTEGRATION_SECTION_ID}
      icon={<LinearIcon className="size-5" />}
      name="Linear"
      description={
        works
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
      statusTone={works ? 'connected' : 'attention'}
      statusLabel={
        works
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
        unreachableNote ? (
          <RecheckButton onClick={connection.canRecheck === false ? null : connection.recheck} />
        ) : !checking ? (
          <Button
            variant={works ? 'outline' : 'default'}
            size="sm"
            disabled={writeBlockedNote !== null}
            onClick={() => setDialogOpen(true)}
          >
            {works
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
      {details}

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
