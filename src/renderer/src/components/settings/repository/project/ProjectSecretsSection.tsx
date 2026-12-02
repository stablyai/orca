import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, KeyRound, Plus, RefreshCw, Server, ShieldAlert, Trash2 } from 'lucide-react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type {
  Project,
  ProjectSecretDeclaration,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import type {
  ProjectSecretBindingSummary,
  ProjectSecretCheckEntry
} from '../../../../../../shared/project/secrets/project-secret-types'
import type { OrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { useAppStore } from '@/store/index'
import {
  checkProjectSecretsReadiness,
  deleteProjectSecretBinding,
  listProjectSecretBindings,
  setProjectSecretBinding
} from '@/lib/project-secrets/project-secret-host-client'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Badge } from '../../../ui/badge'
import { Input } from '../../../ui/input'
import { HostCombobox } from '@/components/host-picker/HostCombobox'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  ProjectSecretBindingEditor,
  type SecretBindingSaveInput
} from './ProjectSecretBindingEditor'

type ProjectSecretsSectionProps = {
  project: Project | null
  yamlHooks: OrcaHooks | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  forceVisible?: boolean
}

const SECRET_NAME_RE = /^[A-Z_][A-Z0-9_]{0,127}$/

export function ProjectSecretsSection({
  project,
  yamlHooks,
  updateProject,
  forceVisible = false
}: ProjectSecretsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const projectHostSetups = useAppStore((s) => s.projectHostSetups)
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const [selectedHostIdOverride, setSelectedHostIdOverride] = useState<ExecutionHostId | null>(null)
  const [newSecretName, setNewSecretName] = useState('')
  const [bindings, setBindings] = useState<ProjectSecretBindingSummary[]>([])
  const [readinessByName, setReadinessByName] = useState<Record<string, ProjectSecretCheckEntry>>(
    {}
  )
  const [checkingReadiness, setCheckingReadiness] = useState(false)
  const [editingSecret, setEditingSecret] = useState<string | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)

  const bindingTargets = useMemo(() => {
    if (!project) {
      return []
    }
    const seen = new Set<ExecutionHostId>()
    const targets: { id: ExecutionHostId; label: string; isRemote: boolean }[] = []
    for (const setup of projectHostSetups) {
      if (setup.projectId !== project.id || seen.has(setup.hostId)) {
        continue
      }
      const parsed = parseExecutionHostId(setup.hostId)
      if (parsed?.kind === 'ssh') {
        continue
      }
      seen.add(setup.hostId)
      const isRemote = parsed?.kind === 'runtime'
      const env = isRemote
        ? runtimeEnvironments.find((entry) => entry.id === parsed.environmentId)
        : null
      targets.push({
        id: setup.hostId,
        label: isRemote
          ? (env?.name ?? parsed.environmentId)
          : t('settings.project.secrets.localHost', 'This device'),
        isRemote
      })
    }
    if (targets.length === 0) {
      targets.push({
        id: LOCAL_EXECUTION_HOST_ID,
        label: t('settings.project.secrets.localHost', 'This device'),
        isRemote: false
      })
    }
    return targets
  }, [project, projectHostSetups, runtimeEnvironments, t])

  const activeTarget =
    bindingTargets.find((entry) => entry.id === selectedHostIdOverride) ?? bindingTargets[0]
  const activeHostId = activeTarget?.id ?? LOCAL_EXECUTION_HOST_ID

  const declarations = useMemo<ProjectSecretDeclaration[]>(() => {
    const map = new Map<string, ProjectSecretDeclaration>()
    for (const decl of yamlHooks?.secrets ?? []) {
      map.set(decl.name, decl)
    }
    for (const decl of project?.config?.secretDeclarations ?? []) {
      map.set(decl.name, decl)
    }
    return [...map.values()]
  }, [project?.config?.secretDeclarations, yamlHooks?.secrets])

  const bindingsSeqRef = useRef(0)
  const readinessSeqRef = useRef(0)

  const loadBindings = useCallback(async (): Promise<void> => {
    if (!project) {
      return
    }
    const seq = ++bindingsSeqRef.current
    try {
      const list = await listProjectSecretBindings(project.id, activeHostId)
      if (bindingsSeqRef.current !== seq) {
        return
      }
      setBindings(list)
    } catch (error) {
      if (bindingsSeqRef.current !== seq) {
        return
      }
      setBindings([])
      setErrorText(error instanceof Error ? error.message : String(error))
    }
  }, [project, activeHostId])

  useEffect(() => {
    void loadBindings()
  }, [loadBindings])

  if (!project || !updateProject) {
    return null
  }

  const bindingByName = new Map(bindings.map((b) => [b.name, b]))

  const handleDeclareSecret = async (): Promise<void> => {
    const normalized = newSecretName.trim().toUpperCase()
    if (!SECRET_NAME_RE.test(normalized)) {
      setErrorText(
        t(
          'settings.project.secrets.invalidName',
          'Use uppercase letters, numbers, and underscores (e.g. DATABASE_URL).'
        )
      )
      return
    }
    setErrorText(null)
    const existing = project.config?.secretDeclarations ?? []
    if (existing.some((d) => d.name === normalized)) {
      setNewSecretName('')
      return
    }
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretDeclarations: [...existing, { name: normalized, required: true }]
      }
    })
    setNewSecretName('')
    setEditingSecret(normalized)
  }

  const handleRemoveDeclaration = async (name: string): Promise<void> => {
    const existing = project.config?.secretDeclarations ?? []
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretDeclarations: existing.filter((d) => d.name !== name)
      }
    })
    await deleteProjectSecretBinding(project.id, name, activeHostId)
    await loadBindings()
  }

  const handleSaveBinding = async (input: SecretBindingSaveInput): Promise<void> => {
    setErrorText(null)
    try {
      await setProjectSecretBinding(input, activeHostId)
      setEditingSecret(null)
      await loadBindings()
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error))
    }
  }

  const handleCheckReadiness = (): void => {
    const seq = ++readinessSeqRef.current
    setCheckingReadiness(true)
    setErrorText(null)
    void checkProjectSecretsReadiness(
      {
        projectId: project.id,
        declarations,
        fresh: true
      },
      activeHostId
    ).then(
      (result) => {
        if (readinessSeqRef.current !== seq) {
          return
        }
        const next: Record<string, ProjectSecretCheckEntry> = {}
        for (const entry of result.entries) {
          next[entry.name] = entry
        }
        setReadinessByName(next)
        setCheckingReadiness(false)
      },
      (error) => {
        if (readinessSeqRef.current !== seq) {
          return
        }
        setErrorText(error instanceof Error ? error.message : String(error))
        setCheckingReadiness(false)
      }
    )
  }

  const sectionTitle = t('settings.project.secrets.secretsTitle', 'Secrets')
  const sectionDescription = t(
    'settings.project.secrets.description',
    'Declare required secret names for this project. Values and vault references resolve on each executing host and are never uploaded to Orca Cloud automatically.'
  )

  return (
    <SearchableSetting
      title={sectionTitle}
      description={sectionDescription}
      keywords={['secrets', 'env', 'aws', '1password', 'vault', 'credentials']}
      forceVisible={forceVisible}
    >
      <SettingsGroup
        title={sectionTitle}
        description={sectionDescription}
        action={
          declarations.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={checkingReadiness}
              onClick={handleCheckReadiness}
            >
              <RefreshCw className={`size-3.5 ${checkingReadiness ? 'animate-spin' : ''}`} />
              {t('settings.project.secrets.checkReadiness', 'Check readiness')}
            </Button>
          ) : null
        }
      >
        {bindingTargets.length > 1 || activeTarget?.isRemote ? (
          <div
            data-settings-row=""
            className="flex flex-wrap items-center justify-between gap-2 py-2.5"
          >
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Server className="size-3.5" />
              {t('settings.project.secrets.targetHost', 'Bindings on host')}
            </span>
            <div className="w-52">
              <HostCombobox
                value={activeHostId}
                options={bindingTargets}
                onChange={(nextId) => {
                  const matched = bindingTargets.find((entry) => entry.id === nextId)
                  if (matched) {
                    readinessSeqRef.current += 1
                    setSelectedHostIdOverride(matched.id)
                    setReadinessByName({})
                    setCheckingReadiness(false)
                    setEditingSecret(null)
                    setErrorText(null)
                  }
                }}
                ariaLabel={t('settings.project.secrets.targetHost', 'Bindings on host')}
              />
            </div>
          </div>
        ) : null}
        {declarations.map((decl) => {
          const summary = bindingByName.get(decl.name)
          const readiness = readinessByName[decl.name]
          const isEditing = editingSecret === decl.name
          const boundLabel =
            summary?.kind === 'host-vault'
              ? summary.hint
                ? t('settings.project.secrets.hostVaultHint', 'Host vault ••••{{hint}}', {
                    hint: summary.hint
                  })
                : t('settings.project.secrets.providerVault', 'Host vault')
              : summary?.referenceDisplay || summary?.kind
          return (
            <div key={decl.name} data-settings-row="" className="space-y-3 py-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40 text-muted-foreground">
                    <KeyRound className="size-4" />
                  </span>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate font-mono text-sm font-medium text-foreground">
                      {decl.name}
                    </span>
                    {summary ? (
                      <Badge variant="secondary">{boundLabel}</Badge>
                    ) : (
                      <Badge variant="outline">
                        {t('settings.project.secrets.unbound', 'Unbound')}
                      </Badge>
                    )}
                    {readiness ? (
                      readiness.status === 'resolved' ? (
                        <CheckCircle2 className="size-3.5 text-status-success" />
                      ) : (
                        <ShieldAlert className="size-3.5 text-destructive" />
                      )
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setEditingSecret(isEditing ? null : decl.name)
                      setErrorText(null)
                    }}
                  >
                    {isEditing
                      ? t('common.cancel', 'Cancel')
                      : summary
                        ? t('settings.project.secrets.rebind', 'Change')
                        : t('settings.project.secrets.bind', 'Bind')}
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-muted-destructive"
                    aria-label={t('settings.project.secrets.remove', 'Remove secret')}
                    onClick={() => void handleRemoveDeclaration(decl.name)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>

              {readiness && readiness.status !== 'resolved' && readiness.error ? (
                <p className="pl-11 text-2xs text-destructive">{readiness.error}</p>
              ) : null}

              {isEditing ? (
                <ProjectSecretBindingEditor
                  key={`${project.id}:${activeHostId}:${decl.name}`}
                  projectId={project.id}
                  secretName={decl.name}
                  connectors={project.config?.secretConnectors}
                  initialKind={summary?.kind}
                  onCancel={() => {
                    setEditingSecret(null)
                    setErrorText(null)
                  }}
                  onSave={handleSaveBinding}
                />
              ) : null}
            </div>
          )
        })}

        <div data-settings-row="" className="flex items-center gap-3 py-3.5">
          <Input
            value={newSecretName}
            onChange={(e) => setNewSecretName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void handleDeclareSecret()
              }
            }}
            placeholder={t('settings.project.secrets.addPlaceholder', 'DATABASE_URL')}
            className="flex-1"
          />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void handleDeclareSecret()}
          >
            <Plus className="size-3.5" />
            {t('settings.project.secrets.declareAction', 'Declare')}
          </Button>
        </div>

        {errorText ? (
          <div data-settings-row="" className="py-3 text-2xs text-destructive">
            {errorText}
          </div>
        ) : null}
      </SettingsGroup>
    </SearchableSetting>
  )
}
