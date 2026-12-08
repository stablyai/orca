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
import type { Project } from '../../../../../../shared/project/project-types'

export type DotenvScopeOption = 'project' | 'folder' | 'global'

function isDotenvScopeOption(value: string): value is DotenvScopeOption {
  return value === 'project' || value === 'folder' || value === 'global'
}

type ImportDotenvScopeFieldsProps = {
  scope: DotenvScopeOption
  onScopeChange: (scope: DotenvScopeOption) => void
  projects: readonly Project[]
  selectedProjectId: string
  onProjectChange: (projectId: string) => void
  folderPath: string
  onFolderPathChange: (folderPath: string) => void
  folderSuggestions: readonly string[]
  disabled: boolean
}

export function ImportDotenvScopeFields({
  scope,
  onScopeChange,
  projects,
  selectedProjectId,
  onProjectChange,
  folderPath,
  onFolderPathChange,
  folderSuggestions,
  disabled
}: ImportDotenvScopeFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const hasProjects = projects.length > 0

  return (
    <>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">
            {t('settings.project.secrets.scopeLabel', 'Target scope')}
          </label>
          <Select
            value={scope}
            disabled={disabled}
            onValueChange={(value) => {
              if (isDotenvScopeOption(value)) {
                onScopeChange(value)
              }
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="folder">
                {t('settings.project.secrets.scopeFolder', 'Specific folder / sub-repo')}
              </SelectItem>
              <SelectItem value="project">
                {t('settings.project.secrets.scopeProject', 'Project-wide')}
              </SelectItem>
              <SelectItem value="global">
                {t('settings.project.secrets.scopeGlobal', 'Global (all projects)')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {hasProjects && scope !== 'global' ? (
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.secretsVault.targetProjectLabel', 'Target project')}
            </label>
            <Select
              value={selectedProjectId}
              disabled={disabled}
              onValueChange={(value) => onProjectChange(value)}
            >
              <SelectTrigger>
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
        {scope === 'folder' ? (
          <div className={hasProjects ? 'col-span-2 space-y-1' : 'space-y-1'}>
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.project.secrets.folderPathLabel', 'Relative folder path')}
            </label>
            <Input
              value={folderPath}
              disabled={disabled}
              onChange={(e) => onFolderPathChange(e.target.value)}
              placeholder={t('settings.project.secrets.folderPathPlaceholder', 'apps/backend')}
            />
          </div>
        ) : null}
      </div>

      {scope === 'folder' && folderSuggestions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {folderSuggestions.map((suggestion) => (
            <Button
              key={suggestion}
              type="button"
              size="xs"
              variant={folderPath === suggestion ? 'secondary' : 'outline'}
              onClick={() => onFolderPathChange(suggestion)}
            >
              {suggestion}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  )
}
