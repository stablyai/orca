import { useEffect, useMemo, useState } from 'react'
import { Folder, FolderKanban, Globe } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { Project } from '../../../../../shared/project/project-types'
import {
  GLOBAL_VAULT_SCOPE,
  type VaultScope,
  type VaultScopeKind
} from '../../../../../shared/agent-secrets/vault-scope'

function isVaultScopeKind(value: string): value is VaultScopeKind {
  return value === 'global' || value === 'project' || value === 'folder'
}

type VaultScopeSelectorProps = {
  value: VaultScope | undefined
  onChange: (next: VaultScope) => void
  disabled?: boolean
}

export function VaultScopeSelector({
  value,
  onChange,
  disabled = false
}: VaultScopeSelectorProps): React.JSX.Element {
  const t = useTranslate()
  const [projects, setProjects] = useState<Project[]>([])

  useEffect(() => {
    let active = true
    if (!window.api?.projects?.list) {
      return
    }
    void window.api.projects
      .list()
      .then((list) => {
        if (active && Array.isArray(list)) {
          setProjects(list)
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  const scope = value ?? GLOBAL_VAULT_SCOPE
  const selectedProjectId =
    scope.kind === 'project' || scope.kind === 'folder'
      ? (scope.projectId ?? projects[0]?.id ?? '')
      : (projects[0]?.id ?? '')
  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  )
  const folderSuggestions = useMemo(
    () => [
      ...new Set(
        (selectedProject?.members ?? [])
          .map((m) => (m.relativePath || m.displayName || '').trim())
          .filter(Boolean)
      )
    ],
    [selectedProject]
  )

  const handleKindChange = (kind: VaultScopeKind): void => {
    if (kind === 'global') {
      onChange(GLOBAL_VAULT_SCOPE)
      return
    }
    const proj = selectedProject ?? projects[0] ?? null
    if (kind === 'project') {
      onChange({
        kind: 'project',
        projectId: proj?.id ?? '',
        ...(proj ? { projectName: proj.displayName } : {})
      })
      return
    }
    const existingFolder = scope.kind === 'folder' ? scope.pathScope : (folderSuggestions[0] ?? '')
    onChange({
      kind: 'folder',
      ...(proj ? { projectId: proj.id, projectName: proj.displayName } : {}),
      pathScope: existingFolder
    })
  }

  const handleProjectChange = (projectId: string): void => {
    const proj = projects.find((p) => p.id === projectId) ?? null
    if (scope.kind === 'project') {
      onChange({
        kind: 'project',
        projectId,
        ...(proj ? { projectName: proj.displayName } : {})
      })
      return
    }
    if (scope.kind === 'folder') {
      const firstMember = (proj?.members ?? [])
        .map((m) => (m.relativePath || m.displayName || '').trim())
        .find(Boolean)
      onChange({
        kind: 'folder',
        projectId,
        ...(proj ? { projectName: proj.displayName } : {}),
        pathScope: scope.pathScope.trim() || firstMember || ''
      })
    }
  }

  const handleFolderChange = (pathScope: string): void => {
    const proj = selectedProject
    onChange({
      kind: 'folder',
      ...(proj ? { projectId: proj.id, projectName: proj.displayName } : {}),
      pathScope
    })
  }

  return (
    <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-2.5">
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">
            {t('settings.secretsVault.scopeLabel', 'Scope')}
          </label>
          <Select
            value={scope.kind}
            disabled={disabled}
            onValueChange={(next) => {
              if (isVaultScopeKind(next)) {
                handleKindChange(next)
              }
            }}
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="global">
                <span className="flex items-center gap-1.5">
                  <Globe className="size-3.5" />
                  {t('settings.secretsVault.scopeGlobal', 'Global (all projects)')}
                </span>
              </SelectItem>
              <SelectItem value="project" disabled={projects.length === 0}>
                <span className="flex items-center gap-1.5">
                  <FolderKanban className="size-3.5" />
                  {t('settings.secretsVault.scopeProject', 'Specific project')}
                </span>
              </SelectItem>
              <SelectItem value="folder">
                <span className="flex items-center gap-1.5">
                  <Folder className="size-3.5" />
                  {t('settings.secretsVault.scopeFolder', 'Specific folder / sub-repo')}
                </span>
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {scope.kind !== 'global' && projects.length > 0 ? (
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.secretsVault.targetProjectLabel', 'Target project')}
            </label>
            <Select
              value={selectedProjectId}
              disabled={disabled}
              onValueChange={handleProjectChange}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      {scope.kind === 'folder' ? (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {t('settings.project.secrets.folderPathLabel', 'Relative folder path')}
          </label>
          <Input
            className="h-8 text-xs"
            value={scope.pathScope}
            disabled={disabled}
            onChange={(e) => handleFolderChange(e.target.value)}
            placeholder={t('settings.project.secrets.folderPathPlaceholder', 'apps/backend')}
          />
          {folderSuggestions.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {folderSuggestions.map((suggestion) => (
                <Button
                  key={suggestion}
                  type="button"
                  size="xs"
                  variant={scope.pathScope === suggestion ? 'secondary' : 'outline'}
                  onClick={() => handleFolderChange(suggestion)}
                >
                  {suggestion}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
