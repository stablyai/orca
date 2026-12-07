import { ChevronDown, ChevronRight, Folder, FolderKanban } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { Project, ProjectConfig } from '../../../../../shared/project/project-types'
import { scopedSecretBindingKey } from '../../../../../shared/project/secrets/secret-scope-matching'
import type { ProjectSecretBindingSummary } from '../../../../../shared/project/secrets/project-secret-types'
import { SettingsBadge } from '../form-controls/SettingsFormControls'
import { SecretsScopeGroupCard, type SecretScopeRow } from './SecretsScopeGroupCard'
import {
  applyProjectBulkAction,
  deleteAllProjectScopeSecrets,
  deleteProjectSecretRow,
  toggleProjectSecretRow
} from './secrets-vault-mutations'

export function buildRowsFromScope(args: {
  declarations: NonNullable<ProjectConfig['secretDeclarations']>
  envVars: Record<string, string>
  bindingKeys: ReadonlySet<string>
  pathScope?: string
}): SecretScopeRow[] {
  const secretRows: SecretScopeRow[] = args.declarations
    .filter((d) => (d.pathScope ?? '') === (args.pathScope ?? ''))
    .map((d) => ({
      id: `secret:${args.pathScope ?? ''}:${d.name}`,
      kind: 'secret' as const,
      name: d.name,
      sealed: d.agentExposure === 'sealed',
      hasBinding: args.bindingKeys.has(scopedSecretBindingKey(d.name, args.pathScope))
    }))
    .toSorted((a, b) => a.name.localeCompare(b.name))

  const envRows: SecretScopeRow[] = Object.entries(args.envVars)
    .map(([name, value]) => ({
      id: `env:${args.pathScope ?? ''}:${name}`,
      kind: 'env' as const,
      name,
      value
    }))
    .toSorted((a, b) => a.name.localeCompare(b.name))

  return [...secretRows, ...envRows]
}

type ProjectSecretsAccordionCardProps = {
  project: Project
  bindings: readonly ProjectSecretBindingSummary[]
  expanded: boolean
  filterQuery: string
  onToggleExpand: () => void
  onMutated: () => Promise<void>
}

export function ProjectSecretsAccordionCard({
  project,
  bindings,
  expanded,
  filterQuery,
  onToggleExpand,
  onMutated
}: ProjectSecretsAccordionCardProps): React.JSX.Element {
  const t = useTranslate()
  const cfg = project.config ?? {}
  const bindingKeys = new Set(bindings.map((b) => b.name))
  const projectWideRows = buildRowsFromScope({
    declarations: cfg.secretDeclarations ?? [],
    envVars: cfg.envVars ?? {},
    bindingKeys
  })
  const folderNames = [
    ...new Set([
      ...Object.keys(cfg.scopedEnvVars ?? {}),
      ...(cfg.secretDeclarations ?? []).map((d) => d.pathScope ?? '').filter(Boolean)
    ])
  ].toSorted((a, b) => a.localeCompare(b))

  const folderGroups = folderNames.map((folder) => ({
    folder,
    rows: buildRowsFromScope({
      declarations: cfg.secretDeclarations ?? [],
      envVars: cfg.scopedEnvVars?.[folder] ?? {},
      bindingKeys,
      pathScope: folder
    })
  }))

  const totalSecrets =
    projectWideRows.filter((r) => r.kind === 'secret').length +
    folderGroups.reduce((acc, g) => acc + g.rows.filter((r) => r.kind === 'secret').length, 0)
  const totalEnv =
    projectWideRows.filter((r) => r.kind === 'env').length +
    folderGroups.reduce((acc, g) => acc + g.rows.filter((r) => r.kind === 'env').length, 0)

  const q = filterQuery.trim().toLowerCase()
  const hasFilterMatch =
    q.length > 0 &&
    (projectWideRows.some((r) => r.name.toLowerCase().includes(q)) ||
      folderGroups.some((g) => g.rows.some((r) => r.name.toLowerCase().includes(q))))

  const isProjectOpen = expanded || hasFilterMatch

  const runAndReload = async (fn: () => Promise<void>): Promise<void> => {
    await fn()
    await onMutated()
  }

  return (
    <div className="rounded-md border border-border/60 bg-card/30">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
        onClick={onToggleExpand}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isProjectOpen ? (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-medium">{project.displayName}</span>
          <SettingsBadge tone="muted">
            {t('settings.secretsVault.groupCounts', '{{secrets}} sealed · {{env}} plain', {
              secrets: totalSecrets,
              env: totalEnv
            })}
          </SettingsBadge>
          {folderGroups.length > 0 ? (
            <SettingsBadge tone="muted">
              {t('settings.secretsVault.folderCount', '{{count}} folder(s)', {
                count: folderGroups.length
              })}
            </SettingsBadge>
          ) : null}
        </div>
      </button>

      {isProjectOpen ? (
        <div className="space-y-2 border-t border-border/50 p-2.5">
          {projectWideRows.length > 0 || folderGroups.length === 0 ? (
            <SecretsScopeGroupCard
              icon={<FolderKanban className="size-3.5" />}
              title={t('settings.secretsVault.projectWideLabel', '{{name}} (Project-wide)', {
                name: project.displayName
              })}
              rows={projectWideRows}
              filterQuery={filterQuery}
              defaultExpanded={projectWideRows.length > 0 && projectWideRows.length <= 8}
              onToggleRowShield={(row) =>
                runAndReload(() => toggleProjectSecretRow(project, undefined, row))
              }
              onDeleteRow={(row) =>
                runAndReload(() => deleteProjectSecretRow(project, undefined, row))
              }
              onBulkAction={(action, selected) =>
                runAndReload(() => applyProjectBulkAction(project, undefined, action, selected))
              }
              onDeleteAll={() =>
                runAndReload(async () => {
                  await deleteAllProjectScopeSecrets(project, undefined)
                  toast.success(
                    t('settings.secretsVault.deletedAllScope', 'Deleted all items in {{scope}}.', {
                      scope: project.displayName
                    })
                  )
                })
              }
            />
          ) : null}

          {folderGroups.map(({ folder, rows }) => (
            <SecretsScopeGroupCard
              key={folder}
              icon={<Folder className="size-3.5" />}
              title={folder}
              subtitle={t('settings.secretsVault.folderScopeSubtitle', 'Folder in {{project}}', {
                project: project.displayName
              })}
              rows={rows}
              filterQuery={filterQuery}
              defaultExpanded={rows.length > 0 && rows.length <= 8}
              onToggleRowShield={(row) =>
                runAndReload(() => toggleProjectSecretRow(project, folder, row))
              }
              onDeleteRow={(row) =>
                runAndReload(() => deleteProjectSecretRow(project, folder, row))
              }
              onBulkAction={(action, selected) =>
                runAndReload(() => applyProjectBulkAction(project, folder, action, selected))
              }
              onDeleteAll={() =>
                runAndReload(async () => {
                  await deleteAllProjectScopeSecrets(project, folder)
                  toast.success(
                    t('settings.secretsVault.deletedAllScope', 'Deleted all items in {{scope}}.', {
                      scope: `${project.displayName} / ${folder}`
                    })
                  )
                })
              }
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
