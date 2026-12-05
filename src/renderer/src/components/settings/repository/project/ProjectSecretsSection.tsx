import { useState } from 'react'
import { Check, KeyRound, Plus, RefreshCw, X } from 'lucide-react'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import type { OrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { HostCombobox } from '@/components/host-picker/HostCombobox'
import {
  SETTINGS_GROUP_ROW_BLEED_CLASS,
  SettingsGroup,
  SettingsGroupScrollRows
} from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { PROJECT_ENV_NAME_RE } from './parse-dotenv-block'
import { ProjectKeyValueRow } from './ProjectKeyValueRow'
import {
  ProjectSecretBindingDialog,
  type SecretBindingSaveInput
} from './ProjectSecretBindingDialog'
import { ProjectSecretRow } from './ProjectSecretRow'
import { useProjectSecretsState } from './use-project-secrets-state'

type ProjectSecretsSectionProps = {
  project: Project | null
  yamlHooks: OrcaHooks | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  onRequestProviderSetup?: (provider: 'aws' | 'onepassword') => void
  forceVisible?: boolean
}

export function ProjectSecretsSection({
  project,
  yamlHooks,
  updateProject,
  onRequestProviderSetup,
  forceVisible = false
}: ProjectSecretsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const [adding, setAdding] = useState(false)
  const [newSecretName, setNewSecretName] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [editingSecret, setEditingSecret] = useState<string | null>(null)

  const state = useProjectSecretsState(project, yamlHooks)

  if (!project || !updateProject) {
    return null
  }

  const bindingByName = new Map(state.bindings.map((b) => [b.name, b]))
  const checkedEntries = Object.values(state.readinessByName)
  const readyCount = checkedEntries.filter((entry) => entry.status === 'resolved').length
  const hasChecked = checkedEntries.length > 0

  const handleAddSecret = async (): Promise<void> => {
    const normalized = newSecretName.trim().toUpperCase()
    if (!PROJECT_ENV_NAME_RE.test(normalized)) {
      setFieldError(t('settings.project.env.invalidNameShort', 'Use A–Z, 0–9, and _'))
      return
    }
    if (state.declarations.some((d) => d.name === normalized)) {
      setFieldError(
        t('settings.project.secrets.duplicateName', '{{name}} already exists', {
          name: normalized
        })
      )
      return
    }
    setFieldError(null)
    const existing = project.config?.secretDeclarations ?? []
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretDeclarations: [...existing, { name: normalized, required: true }]
      }
    })
    setNewSecretName('')
    setAdding(false)
    setEditingSecret(normalized)
  }

  const handleRemoveSecret = async (name: string): Promise<void> => {
    if (state.yamlSecretNames.has(name)) {
      return
    }
    const existing = project.config?.secretDeclarations ?? []
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretDeclarations: existing.filter((d) => d.name !== name)
      }
    })
    await state.clearValueOnAllHosts(name)
  }

  const handleSaveBinding = async (input: SecretBindingSaveInput): Promise<void> => {
    await state.saveBinding(input)
    setEditingSecret(null)
  }

  const sectionTitle = t('settings.project.secrets.secretsTitle', 'Secrets')
  const baseDescription = t(
    'settings.project.secrets.descriptionShort',
    'Resolved on each host when a terminal or agent starts.'
  )
  const editingSummary = editingSecret ? bindingByName.get(editingSecret) : undefined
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
          hasChecked ? (
            <>
              {baseDescription}{' '}
              <span className="text-foreground">
                {t('settings.project.secrets.readySummary', '{{ready}} of {{total}} ready', {
                  ready: readyCount,
                  total: state.declarations.length
                })}
              </span>
            </>
          ) : (
            baseDescription
          )
        }
        wrapAction
        action={
          showHostPicker || state.declarations.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {showHostPicker ? (
                <div className="w-44">
                  <HostCombobox
                    value={state.activeHostId}
                    options={state.bindingTargets}
                    onChange={(nextId) => {
                      state.switchHost(nextId)
                      setEditingSecret(null)
                    }}
                    ariaLabel={t('settings.project.secrets.targetHost', 'Bindings on host')}
                  />
                </div>
              ) : null}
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
          ) : null
        }
      >
        {state.declarations.length === 0 && !adding ? (
          <div data-settings-row="" className="flex flex-col items-center gap-2 py-6 text-center">
            <p className="text-sm text-muted-foreground">
              {t('settings.project.secrets.emptyState', 'No secrets yet')}
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                setAdding(true)
                setFieldError(null)
              }}
            >
              <Plus className="size-3.5" />
              {t('settings.project.secrets.addSecret', 'Add secret')}
            </Button>
          </div>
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
                  isRemoteHost={Boolean(state.activeTarget?.isRemote)}
                  activeHostLabel={state.activeHostLabel}
                  onEdit={() => setEditingSecret(decl.name)}
                  onClearValue={() => void state.clearValueOnActiveHost(decl.name)}
                  onRemoveSecret={() => void handleRemoveSecret(decl.name)}
                />
              ))}
            </SettingsGroupScrollRows>

            {adding ? (
              <ProjectKeyValueRow
                label={
                  <Input
                    value={newSecretName}
                    autoFocus
                    aria-invalid={Boolean(fieldError)}
                    onChange={(e) => {
                      setNewSecretName(e.target.value.toUpperCase())
                      if (fieldError) {
                        setFieldError(null)
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void handleAddSecret()
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setAdding(false)
                        setNewSecretName('')
                        setFieldError(null)
                      }
                    }}
                    placeholder={t('settings.project.secrets.addPlaceholder', 'DATABASE_URL')}
                    variant="code"
                    density="compact"
                  />
                }
                value={
                  <span className="text-xs text-muted-foreground">
                    {t('settings.project.secrets.addEnterHint', 'Press Enter to set its value')}
                  </span>
                }
                actions={
                  <>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={t('common.save', 'Save')}
                      onClick={() => void handleAddSecret()}
                    >
                      <Check className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={t('common.cancel', 'Cancel')}
                      onClick={() => {
                        setAdding(false)
                        setNewSecretName('')
                        setFieldError(null)
                      }}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </>
                }
                below={
                  fieldError ? <p className="text-2xs text-destructive">{fieldError}</p> : null
                }
              />
            ) : (
              <div data-settings-row="" className={SETTINGS_GROUP_ROW_BLEED_CLASS}>
                <button
                  type="button"
                  className="flex h-11 w-full items-center gap-1.5 px-5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
                  onClick={() => {
                    setAdding(true)
                    setFieldError(null)
                  }}
                >
                  <Plus className="size-3.5" />
                  {t('settings.project.secrets.addSecret', 'Add secret')}
                </button>
              </div>
            )}
          </>
        )}

        {state.checkError ? (
          <div data-settings-row="" className="py-2.5 text-xs text-destructive">
            {state.checkError}
          </div>
        ) : null}
      </SettingsGroup>

      {editingSecret ? (
        <ProjectSecretBindingDialog
          key={`${project.id}:${state.activeHostId}:${editingSecret}`}
          open
          projectId={project.id}
          secretName={editingSecret}
          hostLabel={state.activeHostLabel}
          hasExistingBinding={Boolean(editingSummary)}
          connectors={project.config?.secretConnectors}
          initialKind={editingSummary?.kind}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setEditingSecret(null)
            }
          }}
          onSave={handleSaveBinding}
          onRequestProviderSetup={(provider) => {
            onRequestProviderSetup?.(provider)
          }}
        />
      ) : null}
    </SearchableSetting>
  )
}
