import { useMemo, useRef, useState } from 'react'
import { ExternalLink, KeyRound, Plus, RefreshCw } from 'lucide-react'
import type {
  Project,
  ProjectConfig,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import type { OrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import {
  SETTINGS_GROUP_ROW_BLEED_CLASS,
  SettingsGroup,
  SettingsGroupScrollRows
} from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getProjectSecretsSearchEntry } from './project-configuration-search-entries'
import {
  ProjectSecretBindingDialog,
  type SecretBindingSaveInput
} from './ProjectSecretBindingDialog'
import { ProjectSecretRow } from './ProjectSecretRow'
import { removeProjectSecret } from './remove-project-secret'
import { useProjectSecretsState } from './use-project-secrets-state'

const SECRETS_DOCS_URL = 'https://orca.dev/docs/model/secrets-and-environment'

type ProjectSecretsSectionProps = {
  project: Project | null
  yamlHooks: OrcaHooks | null
  /** The computer picked at the top. */
  hostId: ExecutionHostId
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
  hostId,
  updateProject,
  onRequestProviderSetup,
  forceVisible = false
}: ProjectSecretsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [dialogState, setDialogState] = useState<SecretDialogState>(null)
  const sessionSeqRef = useRef(0)

  const state = useProjectSecretsState(project, yamlHooks, hostId)
  const existingNames = useMemo(
    () => new Set(state.declarations.map((decl) => decl.name)),
    [state.declarations]
  )

  if (!project || !updateProject) {
    return null
  }

  const openCreateDialog = (): void => {
    setDialogState({ sessionId: ++sessionSeqRef.current, mode: 'create' })
  }
  const openEditDialog = (name: string): void => {
    setDialogState({ sessionId: ++sessionSeqRef.current, mode: 'edit', name })
  }

  const bindingByName = new Map(state.bindings.map((b) => [b.name, b]))
  const checkedEntries = state.declarations
    .map((decl) => state.readinessByName[decl.name])
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
  const readyCount = checkedEntries.filter((entry) => entry.status === 'resolved').length
  const hasChecked = checkedEntries.length > 0

  const handleRemoveSecret = async (name: string): Promise<void> => {
    if (state.yamlSecretNames.has(name)) {
      return
    }
    const removed = await removeProjectSecret({
      t,
      confirm,
      project,
      name,
      computers: state.bindingTargets,
      pickedId: state.activeHostId,
      hostId,
      isCurrent: state.isCurrent
    })
    if (removed) {
      state.noteRemoved(name)
    }
  }

  const handleDialogSave = async ({
    name,
    binding
  }: {
    name: string
    binding: SecretBindingSaveInput | null
  }): Promise<void> => {
    let syncedConfig: ProjectConfig | undefined
    if (dialogState?.mode === 'create') {
      const latestConfig =
        useAppStore.getState().projects.find((entry) => entry.id === project.id)?.config ??
        project.config
      const existing = latestConfig?.secretDeclarations ?? []
      if (!existing.some((d) => d.name === name)) {
        const nextConfig: ProjectConfig = {
          ...latestConfig,
          secretDeclarations: [...existing, { name, required: true }]
        }
        const updated = await updateProject(project.id, { config: nextConfig })
        if (updated === false) {
          throw new Error(
            t('settings.project.secrets.saveFailed', 'Could not save secret {{name}}. Try again.', {
              name
            })
          )
        }
        syncedConfig = nextConfig
      }
      // Keep the same sessionId so if saveBinding fails, retrying doesn't trip duplicate-name validation.
      setDialogState({ sessionId: dialogState.sessionId, mode: 'edit', name })
    }
    if (binding) {
      await state.saveBinding(binding, syncedConfig)
    }
    setDialogState(null)
  }

  const searchEntry = getProjectSecretsSearchEntry(t)
  const { title: sectionTitle, description: baseDescription } = searchEntry
  const editingName = dialogState?.mode === 'edit' ? dialogState.name : undefined
  const editingSummary = editingName ? bindingByName.get(editingName) : undefined
  const hostName = state.activeTarget?.isRemote ? state.activeHostLabel : null

  return (
    <SearchableSetting {...searchEntry} forceVisible={forceVisible}>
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
            {hasChecked ? (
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
          state.declarations.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={state.checkingReadiness || state.hostUnsupported}
              onClick={state.checkReadiness}
            >
              {state.checkingReadiness ? (
                <LoadingSpinner className="size-3.5" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              {t('settings.project.secrets.checkShort', 'Check')}
            </Button>
          ) : null
        }
      >
        {state.declarations.length === 0 ? (
          state.hostUnsupported ? (
            <div data-settings-row="" className="py-6 text-center text-xs text-muted-foreground">
              {t(
                'settings.project.secrets.hostUnsupported',
                'Update Orca on {{host}} to manage secrets there.',
                { host: state.activeHostLabel }
              )}
            </div>
          ) : (
            <div data-settings-row="" className="flex flex-col items-center gap-2 py-6 text-center">
              <p className="text-sm text-muted-foreground">
                {t('settings.project.secrets.emptyState', 'No secrets yet')}
              </p>
              <Button type="button" size="xs" variant="outline" onClick={openCreateDialog}>
                <Plus className="size-3.5" />
                {t('settings.project.secrets.addSecret', 'Add secret')}
              </Button>
            </div>
          )
        ) : (
          <>
            <SettingsGroupScrollRows rowCount={state.declarations.length} label={sectionTitle}>
              {state.declarations.map((decl) => (
                <ProjectSecretRow
                  key={decl.name}
                  name={decl.name}
                  summary={bindingByName.get(decl.name)}
                  readiness={state.readinessByName[decl.name]}
                  hasChecked={hasChecked}
                  isYamlDeclared={state.yamlSecretNames.has(decl.name)}
                  hostName={hostName}
                  valuesState={state.valuesState}
                  hostUnsupported={state.hostUnsupported}
                  connectors={project.config?.secretConnectors}
                  onEdit={() => openEditDialog(decl.name)}
                  onClearValue={() => void state.clearValueOnActiveHost(decl.name)}
                  onRemoveSecret={() => void handleRemoveSecret(decl.name)}
                />
              ))}
            </SettingsGroupScrollRows>

            {state.hostUnsupported ? (
              <div data-settings-row="" className="py-2.5 text-xs text-muted-foreground">
                {t(
                  'settings.project.secrets.hostUnsupported',
                  'Update Orca on {{host}} to manage secrets there.',
                  { host: state.activeHostLabel }
                )}
              </div>
            ) : (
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
            )}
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
          hostName={hostName}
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
    </SearchableSetting>
  )
}
