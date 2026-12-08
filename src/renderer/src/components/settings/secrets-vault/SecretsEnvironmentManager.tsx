import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Globe, Search, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { readProjectConfigOnHost } from '@/lib/project-secrets/project-secret-host-client'
import { useAppStore } from '@/store/index'
import type { GlobalSecretsSnapshot } from '../../../../../preload/api/cli-vault/cli-vault-api'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { Project } from '../../../../../shared/project/project-types'
import type { ProjectSecretBindingSummary } from '../../../../../shared/project/secrets/project-secret-types'
import {
  ImportDotenvSecretsDialog,
  type DotenvImportBatch
} from '../repository/project/ImportDotenvSecretsDialog'
import { applyGlobalDotenvImportBatch } from '../repository/project/import-dotenv-global-action'
import { applyDotenvImportBatch } from '../repository/project/import-dotenv-secrets-action'
import { ProjectSecretsAccordionCard, buildRowsFromScope } from './ProjectSecretsAccordionCard'
import { SecretsScopeGroupCard, type SecretsBulkAction } from './SecretsScopeGroupCard'
import { runSerializedScope } from './global-secrets-mutations'
import {
  applyGlobalBulkAction,
  deleteAllGlobalSecrets,
  deleteGlobalSecretRow,
  toggleGlobalSecretRow
} from './secrets-vault-mutations'

type ProjectSecretsData = {
  project: Project
  bindings: ProjectSecretBindingSummary[]
}

export function SecretsEnvironmentManager(): React.JSX.Element {
  const t = useTranslate()
  const [globalSnapshot, setGlobalSnapshot] = useState<GlobalSecretsSnapshot | null>(null)
  const [projectEntries, setProjectEntries] = useState<ProjectSecretsData[]>([])
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set())
  const [filterQuery, setFilterQuery] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const reloadRequestId = useRef(0)

  const reload = useCallback(async () => {
    const requestId = ++reloadRequestId.current
    const [globalData, listedProjects] = await Promise.all([
      window.api?.cliVault?.getGlobalSecrets ? window.api.cliVault.getGlobalSecrets() : null,
      window.api?.projects?.list ? window.api.projects.list() : []
    ])
    if (requestId !== reloadRequestId.current) {
      return
    }
    setGlobalSnapshot(globalData)
    const projects = Array.isArray(listedProjects) ? listedProjects : []
    const withBindings = await Promise.all(
      projects.map(async (project): Promise<ProjectSecretsData> => {
        try {
          const bindings = window.api?.projects?.listSecretBindings
            ? await window.api.projects.listSecretBindings({ projectId: project.id })
            : []
          return { project, bindings: Array.isArray(bindings) ? bindings : [] }
        } catch {
          return { project, bindings: [] }
        }
      })
    )
    if (requestId !== reloadRequestId.current) {
      return
    }
    setProjectEntries(withBindings)
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const projects = useMemo(() => projectEntries.map((e) => e.project), [projectEntries])

  const populatedProjectEntries = useMemo(
    () =>
      projectEntries.filter(({ project }) => {
        const cfg = project.config
        if (!cfg) {
          return false
        }
        if ((cfg.secretDeclarations?.length ?? 0) > 0) {
          return true
        }
        if (Object.keys(cfg.envVars ?? {}).length > 0) {
          return true
        }
        return Object.values(cfg.scopedEnvVars ?? {}).some((vars) => Object.keys(vars).length > 0)
      }),
    [projectEntries]
  )

  const globalRows = useMemo(() => {
    if (!globalSnapshot) {
      return []
    }
    const bindingKeys = new Set(globalSnapshot.bindings.map((b) => b.name))
    return buildRowsFromScope({
      declarations: globalSnapshot.secretDeclarations,
      envVars: globalSnapshot.envVars,
      bindingKeys
    })
  }, [globalSnapshot])

  const handleImport = async (batch: DotenvImportBatch): Promise<void> => {
    if (batch.scope === 'global') {
      await runSerializedScope('global', () => applyGlobalDotenvImportBatch(batch))
      toast.success(
        t(
          'settings.cliVault.globalImported',
          'Imported {{secrets}} global secret(s) and {{env}} global env var(s).',
          { secrets: batch.secrets.length, env: Object.keys(batch.envVars).length }
        )
      )
      await reload()
      return
    }

    const currentTarget = batch.projectId
      ? (projects.find((p) => p.id === batch.projectId) ?? null)
      : null
    let targetProject = currentTarget
    if (targetProject && window.api?.projects?.list) {
      const listed = await window.api.projects.list()
      targetProject = Array.isArray(listed)
        ? (listed.find((p) => p.id === batch.projectId) ?? null)
        : targetProject
    }
    if (!targetProject) {
      throw new Error(
        t(
          'settings.secretsVault.projectUnavailable',
          'The selected project is no longer available. Refresh and try again.'
        )
      )
    }

    await runSerializedScope(`project:${targetProject.id}`, () =>
      applyDotenvImportBatch({
        batch,
        project: targetProject,
        latestConfig: targetProject.config,
        getLatestConfig: () =>
          useAppStore.getState().projects.find((p) => p.id === targetProject.id)?.config ??
          targetProject.config,
        readConfig: () => readProjectConfigOnHost(targetProject.id, LOCAL_EXECUTION_HOST_ID),
        updateProject: (projectId, updates) =>
          useAppStore.getState().updateProject(projectId, updates, LOCAL_EXECUTION_HOST_ID),
        saveBinding: async (binding) => {
          if (binding.kind === 'host-vault') {
            await window.api.projects.setSecretBinding({
              projectId: targetProject.id,
              name: binding.name,
              kind: 'host-vault',
              literalValue: binding.literalValue
            })
          }
        }
      })
    )
    setExpandedProjects((prev) => new Set(prev).add(targetProject.id))
    toast.success(
      t(
        'settings.secretsVault.importedToProject',
        'Imported {{secrets}} secret(s) and {{env}} env var(s) into {{target}}.',
        {
          secrets: batch.secrets.length,
          env: Object.keys(batch.envVars).length,
          target: batch.pathScope
            ? `${targetProject.displayName} / ${batch.pathScope}`
            : targetProject.displayName
        }
      )
    )
    await reload()
  }

  const toggleProjectExpand = (projectId: string): void => {
    setExpandedProjects((prev) => {
      const next = new Set(prev)
      if (next.has(projectId)) {
        next.delete(projectId)
      } else {
        next.add(projectId)
      }
      return next
    })
  }

  const runAndReload = async (fn: () => Promise<void>): Promise<void> => {
    try {
      await fn()
      await reload()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className="space-y-3 border-t border-border/60 pt-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <Globe className="size-4 text-muted-foreground" />
            {t('settings.secretsVault.envTitle', 'Secrets & environment')}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.secretsVault.envDesc',
              'Grouped by Global, Project, and Folder. Precedence: Folder > Project > Global. Sealed secrets stay encrypted and hidden from agent env.'
            )}
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
          <Upload className="size-3.5" />
          {t('settings.cliVault.importGlobalDotenv', 'Import .env')}
        </Button>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={filterQuery}
          onChange={(e) => setFilterQuery(e.target.value)}
          placeholder={t('settings.secretsVault.filterPlaceholder', 'Filter secrets & env vars…')}
          className="h-8 pl-8 text-xs"
        />
      </div>

      <SecretsScopeGroupCard
        icon={<Globe className="size-3.5" />}
        title={t('settings.secretsVault.globalScopeTitle', 'Global')}
        subtitle={t(
          'settings.secretsVault.globalScopeSubtitle',
          'Inherited by every project and terminal'
        )}
        rows={globalRows}
        filterQuery={filterQuery}
        defaultExpanded={globalRows.length > 0 && globalRows.length <= 8}
        onToggleRowShield={(row) => runAndReload(() => toggleGlobalSecretRow(row))}
        onDeleteRow={(row) => runAndReload(() => deleteGlobalSecretRow(row))}
        onBulkAction={(action: SecretsBulkAction, selected) =>
          runAndReload(() => applyGlobalBulkAction(action, selected))
        }
        onDeleteAll={() =>
          runAndReload(async () => {
            await deleteAllGlobalSecrets()
            toast.success(
              t(
                'settings.secretsVault.deletedAllGlobal',
                'Deleted all global secrets and env vars.'
              )
            )
          })
        }
      />

      {populatedProjectEntries.length > 0 ? (
        <div className="space-y-2 pt-1">
          <div className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            {t('settings.secretsVault.projectsHeading', 'Projects & folders')}
          </div>
          {populatedProjectEntries.map(({ project, bindings }) => (
            <ProjectSecretsAccordionCard
              key={project.id}
              project={project}
              bindings={bindings}
              expanded={expandedProjects.has(project.id)}
              filterQuery={filterQuery}
              onToggleExpand={() => toggleProjectExpand(project.id)}
              onMutated={reload}
            />
          ))}
        </div>
      ) : null}

      {importOpen ? (
        <ImportDotenvSecretsDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          allowProjectScopes={projects.length > 0}
          projects={projects}
          onImport={handleImport}
        />
      ) : null}
    </div>
  )
}
