import { useMemo, useRef, useState } from 'react'
import { ExternalLink, KeyRound, Plus, RefreshCw, Upload } from 'lucide-react'
import { toast } from 'sonner'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  Project,
  ProjectConfig,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import type { ProjectSecretAgentExposure } from '../../../../../../shared/project/project-config-types'
import { scopedSecretBindingKey } from '../../../../../../shared/project/secrets/secret-scope-matching'
import type { OrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { useAppStore } from '@/store/index'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { readProjectConfigOnHost } from '@/lib/project-secrets/project-secret-host-client'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { HostCombobox } from '@/components/host-picker/HostCombobox'
import {
  SETTINGS_GROUP_ROW_BLEED_CLASS,
  SettingsGroup,
  SettingsGroupScrollRows
} from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { runSerializedScope } from '../../secrets-vault/global-secrets-mutations'
import { ImportDotenvSecretsDialog, type DotenvImportBatch } from './ImportDotenvSecretsDialog'
import { applyDotenvImportBatch } from './import-dotenv-secrets-action'
import {
  ProjectSecretBindingDialog,
  type SecretBindingSaveInput
} from './ProjectSecretBindingDialog'
import { ProjectSecretRow } from './ProjectSecretRow'
import { useProjectSecretsState } from './use-project-secrets-state'

const SECRETS_DOCS_URL = 'https://orca.dev/docs/model/secrets-and-environment'

type ProjectSecretsSectionProps = {
  project: Project | null
  yamlHooks: OrcaHooks | null
  selectedHostId?: ExecutionHostId
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  onRequestProviderSetup?: (provider: 'aws' | 'onepassword') => void
  forceVisible?: boolean
}

type SecretDialogState =
  | { sessionId: number; mode: 'create' }
  | { sessionId: number; mode: 'edit'; name: string }
  | null

export function ProjectSecretsSection({
  project,
  yamlHooks,
  selectedHostId,
  updateProject,
  onRequestProviderSetup,
  forceVisible = false
}: ProjectSecretsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const [dialogState, setDialogState] = useState<SecretDialogState>(null)
  const [importOpen, setImportOpen] = useState(false)
  const sessionSeqRef = useRef(0)

  const state = useProjectSecretsState(project, yamlHooks)
  const folderSuggestions = useMemo(() => {
    const paths = (project?.members ?? [])
      .map((m) => (m.relativePath || m.displayName || '').trim())
      .filter(Boolean)
    return [...new Set(paths)]
  }, [project?.members])
  const existingNames = useMemo(
    () => new Set(state.declarations.map((decl) => decl.name)),
    [state.declarations]
  )

  if (!project || !updateProject) {
    return null
  }

  const openCreateDialog = (): void =>
    setDialogState({ sessionId: ++sessionSeqRef.current, mode: 'create' })
  const openEditDialog = (name: string): void =>
    setDialogState({ sessionId: ++sessionSeqRef.current, mode: 'edit', name })

  const bindingByName = new Map(state.bindings.map((b) => [b.name, b]))
  const checkedEntries = state.declarations
    .map((decl) => state.readinessByName[scopedSecretBindingKey(decl.name, decl.pathScope)])
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
  const readyCount = checkedEntries.filter((entry) => entry.status === 'resolved').length

  const getLatestConfig = (): ProjectConfig | undefined =>
    useAppStore.getState().projects.find((entry) => entry.id === project.id)?.config ??
    project.config

  const saveFailedMessage = (name: string): string =>
    t('settings.project.secrets.saveFailed', 'Could not save secret {{name}}. Try again.', { name })

  const runProjectMutation = <T,>(task: () => Promise<T>): Promise<T> =>
    runSerializedScope(`project:${project.id}`, task)

  const handleToggleAgentExposure = async (
    name: string,
    pathScope?: string,
    currentExposure?: ProjectSecretAgentExposure
  ): Promise<void> => {
    const targetExposure = currentExposure === 'sealed' ? ('direct' as const) : ('sealed' as const)
    try {
      await runProjectMutation(async () => {
        const latestConfig = getLatestConfig()
        const existing = latestConfig?.secretDeclarations ?? []
        const matches = (d: { name: string; pathScope?: string }) =>
          d.name === name && (d.pathScope ?? '') === (pathScope ?? '')
        const nextDeclarations = existing.some(matches)
          ? existing.map((d) => (matches(d) ? { ...d, agentExposure: targetExposure } : d))
          : [
              ...existing,
              { name, ...(pathScope ? { pathScope } : {}), agentExposure: targetExposure }
            ]
        const updated = await updateProject(project.id, {
          config: { ...latestConfig, secretDeclarations: nextDeclarations }
        })
        if (updated === false) {
          toast.error(saveFailedMessage(name))
        }
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const handleImportDotenv = async (batch: DotenvImportBatch): Promise<void> => {
    await runSerializedScope(batch.scope === 'global' ? 'global' : `project:${project.id}`, () =>
      applyDotenvImportBatch({
        batch,
        project,
        latestConfig: getLatestConfig(),
        getLatestConfig,
        readConfig: () => readProjectConfigOnHost(project.id, selectedHostId),
        updateProject,
        saveBinding: state.saveBinding,
        hostId: state.activeHostId,
        onBindingDeleted: state.clearValueOnActiveHost
      })
    )
    const counts = { secrets: batch.secrets.length, env: Object.keys(batch.envVars).length }
    toast.success(
      batch.scope === 'global'
        ? t(
            'settings.cliVault.globalImported',
            'Imported {{secrets}} global secret(s) and {{env}} global env var(s).',
            counts
          )
        : t(
            'settings.project.secrets.dotenvImportedToast',
            'Imported {{secrets}} secret(s) and {{env}} env var(s). You can now remove your local .env file.',
            counts
          )
    )
  }

  const handleRemoveSecret = async (name: string, pathScope?: string): Promise<void> => {
    if (!pathScope && state.yamlSecretNames.has(name)) {
      return
    }
    try {
      await runProjectMutation(async () => {
        const latestConfig = getLatestConfig()
        const existing = latestConfig?.secretDeclarations ?? []
        const updated = await updateProject(project.id, {
          config: {
            ...latestConfig,
            secretDeclarations: existing.filter(
              (d) => !(d.name === name && (d.pathScope ?? '') === (pathScope ?? ''))
            )
          }
        })
        if (updated === false) {
          toast.error(
            t(
              'settings.project.secrets.removeFailed',
              'Could not remove secret {{name}}. Try again.',
              { name }
            )
          )
          return
        }
        const failedHosts = await state.clearValueOnAllHosts(
          scopedSecretBindingKey(name, pathScope)
        )
        if (failedHosts.length > 0) {
          toast.warning(
            t(
              'settings.project.secrets.removePartialHosts',
              'Removed {{name}}, but could not clear stored values on: {{hosts}}',
              { name, hosts: failedHosts.join(', ') }
            )
          )
        }
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const handleDialogSave = async (input: {
    name: string
    binding: SecretBindingSaveInput | null
  }): Promise<void> => {
    const { name, binding } = input
    const currentDialog = dialogState
    await runProjectMutation(async () => {
      let syncedConfig: ProjectConfig | undefined
      if (currentDialog?.mode === 'create') {
        const latestConfig = getLatestConfig()
        const existing = latestConfig?.secretDeclarations ?? []
        if (!existing.some((d) => d.name === name)) {
          const nextConfig: ProjectConfig = {
            ...latestConfig,
            secretDeclarations: [...existing, { name, required: true }]
          }
          if ((await updateProject(project.id, { config: nextConfig })) === false) {
            throw new Error(saveFailedMessage(name))
          }
          syncedConfig = nextConfig
        }
        // Keep the same sessionId so if saveBinding fails, retrying doesn't trip duplicate-name validation.
        setDialogState({ sessionId: currentDialog.sessionId, mode: 'edit', name })
      }
      if (binding) {
        await state.saveBinding(binding, syncedConfig)
      }
      setDialogState(null)
    })
  }

  const sectionTitle = t('settings.project.secrets.secretsTitle', 'Secrets')
  const baseDescription = t(
    'settings.project.secrets.descriptionShort',
    'Resolved on each host when a terminal or agent starts.'
  )
  const editingName = dialogState?.mode === 'edit' ? dialogState.name : undefined
  const editingSummary = editingName ? bindingByName.get(editingName) : undefined
  const showHostPicker = state.bindingTargets.length > 1 || Boolean(state.activeTarget?.isRemote)

  return (
    <SearchableSetting
      title={sectionTitle}
      description={baseDescription}
      keywords={['secrets', 'env', 'aws', '1password', 'vault', 'credentials']}
      forceVisible={forceVisible}
    >
      <SettingsGroup
        title={
          <span className="inline-flex items-center gap-2">
            <KeyRound className="size-4 text-muted-foreground" />
            {sectionTitle}
          </span>
        }
        description={
          <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span>{baseDescription}</span>
            {checkedEntries.length > 0 ? (
              <span className="text-foreground">
                {t('settings.project.secrets.readySummary', '{{ready}} of {{total}} ready', {
                  ready: readyCount,
                  total: state.declarations.length
                })}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void openSystemHttpLink(SECRETS_DOCS_URL)}
              className="inline-flex items-center gap-0.5 text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground"
            >
              {t('settings.project.secrets.docsLink', 'Docs')}
              <ExternalLink className="size-3" />
            </button>
          </span>
        }
        wrapAction
        action={
          <div className="flex flex-wrap items-center gap-2">
            {showHostPicker ? (
              <div className="w-44">
                <HostCombobox
                  value={state.activeHostId}
                  options={state.bindingTargets}
                  onChange={(nextId) => {
                    state.switchHost(nextId)
                    setDialogState(null)
                  }}
                  ariaLabel={t('settings.project.secrets.targetHost', 'Bindings on host')}
                />
              </div>
            ) : null}
            <Button type="button" size="sm" variant="outline" onClick={() => setImportOpen(true)}>
              <Upload className="size-3.5" />
              {t('settings.project.secrets.importDotenv', 'Import .env')}
            </Button>
            {state.declarations.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={state.checkingReadiness}
                onClick={state.checkReadiness}
              >
                {state.checkingReadiness ? (
                  <LoadingSpinner className="size-3.5" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
                {t('settings.project.secrets.checkShort', 'Check')}
              </Button>
            ) : null}
          </div>
        }
      >
        {state.declarations.length === 0 ? (
          <div data-settings-row="" className="flex flex-col items-center gap-2 py-6 text-center">
            <p className="text-sm text-muted-foreground">
              {t('settings.project.secrets.emptyState', 'No secrets yet')}
            </p>
            <Button type="button" size="xs" variant="outline" onClick={openCreateDialog}>
              <Plus className="size-3.5" />
              {t('settings.project.secrets.addSecret', 'Add secret')}
            </Button>
          </div>
        ) : (
          <>
            <SettingsGroupScrollRows rowCount={state.declarations.length} label={sectionTitle}>
              {state.declarations.map((decl) => {
                const bindingKey = scopedSecretBindingKey(decl.name, decl.pathScope)
                return (
                  <ProjectSecretRow
                    key={bindingKey}
                    name={decl.name}
                    summary={bindingByName.get(bindingKey)}
                    readiness={state.readinessByName[bindingKey]}
                    hasChecked={checkedEntries.length > 0}
                    isYamlDeclared={!decl.pathScope && state.yamlSecretNames.has(decl.name)}
                    agentExposure={decl.agentExposure ?? 'direct'}
                    pathScope={decl.pathScope}
                    isRemoteHost={Boolean(state.activeTarget?.isRemote)}
                    activeHostLabel={state.activeHostLabel}
                    connectors={project.config?.secretConnectors}
                    onEdit={() => openEditDialog(bindingKey)}
                    onToggleAgentExposure={() =>
                      void handleToggleAgentExposure(decl.name, decl.pathScope, decl.agentExposure)
                    }
                    onClearValue={() => void state.clearValueOnActiveHost(bindingKey)}
                    onRemoveSecret={() => void handleRemoveSecret(decl.name, decl.pathScope)}
                  />
                )
              })}
            </SettingsGroupScrollRows>

            <button
              type="button"
              data-settings-row=""
              data-settings-row-hover=""
              className={`${SETTINGS_GROUP_ROW_BLEED_CLASS} flex w-[calc(100%+2.5rem)] items-center gap-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground`}
              onClick={openCreateDialog}
            >
              <Plus className="size-3.5" />
              {t('settings.project.secrets.addSecret', 'Add secret')}
            </button>
          </>
        )}

        {state.checkError ? (
          <div data-settings-row="" className="py-2.5 text-xs text-destructive">
            {state.checkError}
          </div>
        ) : null}
      </SettingsGroup>

      {dialogState ? (
        <ProjectSecretBindingDialog
          key={`${project.id}:${state.activeHostId}:${dialogState.sessionId}`}
          open
          mode={dialogState.mode}
          projectId={project.id}
          secretName={editingName}
          existingNames={existingNames}
          hostLabel={state.activeHostLabel}
          hasExistingBinding={Boolean(editingSummary)}
          connectors={project.config?.secretConnectors}
          initialKind={editingSummary?.kind}
          initialReference={editingSummary?.referenceDisplay}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setDialogState(null)
            }
          }}
          onSave={handleDialogSave}
          onRequestProviderSetup={(provider) => {
            onRequestProviderSetup?.(provider)
          }}
        />
      ) : null}
      <ImportDotenvSecretsDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        allowProjectScopes
        projects={[project]}
        initialProjectId={project.id}
        folderSuggestions={folderSuggestions}
        onImport={handleImportDotenv}
      />
    </SearchableSetting>
  )
}
