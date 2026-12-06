import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle, ServerCog, Unlink } from 'lucide-react'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { LinearApiKeyDialog } from '@/components/integrations/task-trackers/linear-api-key-dialog'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useProviderRuntimeSessionGeneration } from '@/runtime/hosts/observations/provider-runtime-context'
import { getLinearHostTarget, getLinearRuntimeContextKey } from '@/runtime/linear/linear-host-scope'
import { recomputeOn } from '@/lib/recompute-on'
import {
  getLocalExecutionHostLabel,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import {
  SettingsSearchableSelect,
  type SettingsSearchableSelectOption
} from '@/components/settings/form-controls/SettingsSearchableSelect'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStore } from '@/store/index'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import { LinearAgentSkillInstallCta } from '../../skills/setup/linear-agent-skill-install-cta'
import { LINEAR_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'
import { useTranslate } from '@/i18n/use-translate'

type VerificationResult = { state: 'ok' | 'error'; error?: string }

export function LinearIntegrationCard(): React.JSX.Element {
  const t = useTranslate()
  const linearStatus = useAppStore((s) => s.linearStatus)
  const linearStatusChecked = useAppStore((s) => s.linearStatusChecked)
  const linearStatusContextKey = useAppStore((s) => s.linearStatusContextKey)
  const disconnectLinear = useAppStore((s) => s.disconnectLinear)
  const disconnectLinearWorkspace = useAppStore((s) => s.disconnectLinearWorkspace)
  const checkLinearConnection = useAppStore((s) => s.checkLinearConnection)
  const testLinearConnection = useAppStore((s) => s.testLinearConnection)
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const mountedRef = useMountedRef()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [testingWorkspaceId, setTestingWorkspaceId] = useState<string | null>(null)
  const [testResultByWorkspace, setTestResultByWorkspace] = useState<
    Record<string, VerificationResult>
  >({})

  const providerRuntimeSessionGeneration = useProviderRuntimeSessionGeneration()
  const linearRuntimeContextKey = recomputeOn([providerRuntimeSessionGeneration], () =>
    getLinearRuntimeContextKey(settings)
  )
  const contextMatches = linearStatusContextKey === linearRuntimeContextKey
  const checking = !contextMatches || !linearStatusChecked
  const connected = contextMatches && linearStatus.connected
  const workspaces = linearStatus.workspaces ?? []
  const linearHostTarget = getLinearHostTarget(settings)
  const linearRuntimeContextKeyRef = useRef(linearRuntimeContextKey)
  useEffect(() => {
    linearRuntimeContextKeyRef.current = linearRuntimeContextKey
  }, [linearRuntimeContextKey])
  const subordinateRowClass = useIntegrationSubordinateRowClass('flex items-center gap-3')

  const handleHostChange = (nextHostId: ExecutionHostId | null): void => {
    setTestResultByWorkspace({})
    void updateSettings({ linearHostId: nextHostId })
  }

  const handleDisconnect = async (workspaceId?: string): Promise<void> => {
    await (workspaceId ? disconnectLinearWorkspace(workspaceId) : disconnectLinear())
    if (mountedRef.current) {
      setTestResultByWorkspace({})
    }
  }

  // Decrypt Linear keys only on explicit verification to avoid surprise keychain prompts.
  const handleTest = async (workspaceId: string): Promise<void> => {
    const startedContextKey = linearRuntimeContextKey
    setTestingWorkspaceId(workspaceId)
    setTestResultByWorkspace((prev) => {
      const next = { ...prev }
      delete next[workspaceId]
      return next
    })
    const result = await testLinearConnection(workspaceId)
    if (!mountedRef.current || linearRuntimeContextKeyRef.current !== startedContextKey) {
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
          : t(
              'auto.components.settings.task.tracker.integration.cards.statusNotConnected',
              'Not connected'
            )
      }
      actions={
        !checking ? (
          <Button
            variant={connected ? 'outline' : 'default'}
            size="sm"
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
        <LinearHostScopeRow
          target={linearHostTarget}
          environments={runtimeEnvironments}
          onChangeHost={handleHostChange}
        />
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
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">
                      {workspace.organizationName}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {workspace.displayName}
                      {workspace.email ? ` · ${workspace.email}` : ''}
                    </p>
                  </div>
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
                    disabled={testing}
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
                    onClick={() => void handleDisconnect(workspace.id)}
                    aria-label={t(
                      'auto.components.settings.task.tracker.integration.cards.dd3529015d',
                      'Disconnect {{value0}}',
                      { value0: workspace.organizationName }
                    )}
                    className="rounded-md p-1 text-muted-foreground/50 transition-colors hover:text-destructive"
                  >
                    <Unlink className="size-3.5" />
                  </button>
                </div>
              )
            })}
            <p className="text-[11px] text-muted-foreground/70">
              {t(
                'auto.components.settings.task.tracker.integration.cards.6224fe9d34',
                'Each connected Linear workspace has one key stored by the selected Linear host. Full-access keys can cover all teams the key owner can access; restricted keys can be replaced any time.'
              )}
            </p>
          </div>
        ) : !checking ? (
          <>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.task.tracker.integration.cards.cef18762a2',
                'Add access with a Personal API key from your Linear settings. Full-access keys can see every team the key owner can reach.'
              )}
            </p>
            <Button variant="ghost" size="sm" onClick={() => void checkLinearConnection(true)}>
              {t('auto.components.settings.task.tracker.integration.cards.c90f2ef419', 'Re-check')}
            </Button>
          </>
        ) : null}
        <LinearAgentSkillInstallCta settings={settings} />
      </IntegrationCardDetails>

      <LinearApiKeyDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        connectLabel="Add Linear access"
        onConnected={() => setTestResultByWorkspace({})}
        overlayClassName="z-[110]"
        contentClassName="z-[120]"
      />
    </IntegrationCardShell>
  )
}

function LinearHostScopeRow({
  target,
  environments,
  onChangeHost
}: {
  target: ReturnType<typeof getLinearHostTarget>
  environments: readonly { id: string; name: string }[]
  onChangeHost: (nextHostId: ExecutionHostId | null) => void
}) {
  const t = useTranslate()
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const subordinateRowClass = useIntegrationSubordinateRowClass('text-xs')

  const isWebClient = isPairedWebClientWindow()
  const localLabel = isWebClient
    ? t('taskProviders.linear.pairedServerHostLabel', 'Paired server')
    : translateLocalExecutionHostLabel(getLocalExecutionHostLabel())
  const selectedEnvironmentId = target.kind === 'environment' ? target.environmentId : null
  const selectedEnvironment = selectedEnvironmentId
    ? environments.find((env) => env.id === selectedEnvironmentId)
    : undefined
  const scopeLabel = selectedEnvironmentId
    ? selectedEnvironment?.name?.trim()
      ? t(
          'auto.components.settings.providerAccountScope.remoteServer',
          'Remote server: {{value0}}',
          {
            value0: selectedEnvironment.name.trim()
          }
        )
      : t('auto.components.settings.AccountsPane.accountScopeRemoteServerUnnamed', 'Remote server')
    : localLabel

  const showPicker = !isWebClient && (environments.length > 0 || selectedEnvironmentId !== null)
  const selectedValue = selectedEnvironmentId
    ? toRuntimeExecutionHostId(selectedEnvironmentId)
    : 'local'

  const options: SettingsSearchableSelectOption[] = [
    { value: 'local', label: localLabel },
    ...environments.map((env) => ({
      value: toRuntimeExecutionHostId(env.id),
      label: env.name,
      keywords: [env.id]
    }))
  ]
  if (selectedEnvironmentId && !selectedEnvironment) {
    options.push({
      value: selectedValue,
      label: t(
        'auto.components.settings.SettingsHostScopePicker.unavailable',
        '{{value0}} (unavailable)',
        { value0: selectedEnvironmentId }
      ),
      keywords: [selectedEnvironmentId],
      disabled: true
    })
  }

  const description = isWebClient
    ? t(
        'taskProviders.linear.pairedServerHostScopeDescription',
        'Credentials and issue requests for Linear run on the paired Orca server.'
      )
    : selectedEnvironmentId
      ? t(
          'taskProviders.linear.remoteHostScopeDescription',
          'Credentials and issue requests for Linear run on this remote server. Choose this desktop client to keep Linear local.'
        )
      : showPicker
        ? t(
            'taskProviders.linear.localHostScopePickerDescription',
            'Credentials and issue requests for Linear run on this desktop client. Choose a remote server to run Linear there instead.'
          )
        : t(
            'taskProviders.linear.localHostScopeDescription',
            'Credentials and issue requests for Linear run on this desktop client.'
          )

  const openHostsSettings = (): void => {
    openSettingsPage()
    openSettingsTarget({ pane: 'servers', repoId: null, sectionId: 'default-runtime' })
  }

  return (
    <div className={subordinateRowClass}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-[min(14rem,100%)] flex-1">
          <span className="font-medium text-foreground">
            {t(
              'auto.components.settings.ProviderHostScopeControl.scope_label',
              '{{value0}}: {{value1}}',
              {
                value0: t(
                  'auto.components.settings.task.tracker.integration.cards.account_scope_prefix',
                  'Account scope'
                ),
                value1: scopeLabel
              }
            )}
          </span>
          <div className="mt-0.5 text-muted-foreground">{description}</div>
        </div>
        {showPicker ? (
          <div className="shrink-0">
            <SettingsSearchableSelect
              compact
              ariaLabel={t('taskProviders.linear.hostScopeSelectLabel', 'Linear host')}
              value={selectedValue}
              groups={[{ key: 'linear-hosts', options }]}
              searchPlaceholder={t(
                'auto.components.settings.SettingsSearchableSelect.searchHosts',
                'Search hosts…'
              )}
              onValueChange={(next) => {
                const parsed = parseExecutionHostId(next)
                onChangeHost(parsed?.kind === 'runtime' ? parsed.id : null)
              }}
            />
          </div>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={openHostsSettings}
          >
            <ServerCog className="size-3.5" />
            {t(
              'auto.components.settings.ProviderHostScopeControl.change_host',
              'Open Remote Servers'
            )}
          </Button>
        )}
      </div>
    </div>
  )
}
