import { useState } from 'react'
import { Plus, Trash2, Variable } from 'lucide-react'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'

type ProjectEnvVarsSectionProps = {
  project: Project | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  forceVisible?: boolean
}

const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,127}$/

export function ProjectEnvVarsSection({
  project,
  updateProject,
  forceVisible = false
}: ProjectEnvVarsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const [newKey, setNewKey] = useState('')
  const [newValue, setNewValue] = useState('')
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editingValue, setEditingValue] = useState('')
  const [errorText, setErrorText] = useState<string | null>(null)

  if (!project || !updateProject) {
    return null
  }

  const envVars = project.config?.envVars ?? {}
  const entries = Object.entries(envVars).toSorted(([a], [b]) => a.localeCompare(b))

  const saveEnvVars = async (next: Record<string, string>): Promise<void> => {
    await updateProject(project.id, {
      config: {
        ...project.config,
        envVars: next
      }
    })
  }

  const handleAdd = async (): Promise<void> => {
    const key = newKey.trim().toUpperCase()
    if (!ENV_NAME_RE.test(key)) {
      setErrorText(
        t(
          'settings.project.env.invalidName',
          'Use uppercase letters, numbers, and underscores (e.g. ENV_NAME).'
        )
      )
      return
    }
    setErrorText(null)
    await saveEnvVars({ ...envVars, [key]: newValue })
    setNewKey('')
    setNewValue('')
  }

  const handleSaveEdit = async (key: string): Promise<void> => {
    setErrorText(null)
    await saveEnvVars({ ...envVars, [key]: editingValue })
    setEditingKey(null)
    setEditingValue('')
  }

  const handleRemove = async (key: string): Promise<void> => {
    const next = { ...envVars }
    delete next[key]
    await saveEnvVars(next)
    if (editingKey === key) {
      setEditingKey(null)
      setEditingValue('')
    }
  }

  return (
    <SearchableSetting
      title={t('settings.project.env.title', 'Environment variables')}
      description={t(
        'settings.project.env.description',
        'Plain, non-secret variables injected into worktree terminals, agents, and hooks across hosts.'
      )}
      keywords={['env', 'environment', 'variables', 'config']}
      forceVisible={forceVisible}
    >
      <SettingsGroup
        title={t('settings.project.env.title', 'Environment variables')}
        description={t(
          'settings.project.env.description',
          'Plain, non-secret variables injected into worktree terminals, agents, and hooks across hosts.'
        )}
      >
        {entries.map(([key, value]) => {
          const isEditing = editingKey === key
          return (
            <div key={key} data-settings-row="" className="space-y-3 py-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40 text-muted-foreground">
                    <Variable className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="truncate font-mono text-sm font-medium text-foreground">
                      {key}
                    </div>
                    <div className="truncate font-mono text-xs text-muted-foreground">
                      {value || t('settings.project.env.emptyValue', '(empty)')}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      if (isEditing) {
                        setEditingKey(null)
                        setEditingValue('')
                      } else {
                        setEditingKey(key)
                        setEditingValue(value)
                      }
                    }}
                  >
                    {isEditing
                      ? t('common.cancel', 'Cancel')
                      : t('settings.project.env.edit', 'Edit')}
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-muted-destructive"
                    aria-label={t('settings.project.env.remove', 'Remove environment variable')}
                    onClick={() => void handleRemove(key)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>

              {isEditing ? (
                <div className="ml-11 flex items-center gap-2">
                  <Input
                    value={editingValue}
                    onChange={(e) => setEditingValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void handleSaveEdit(key)
                      }
                    }}
                    placeholder={t('settings.project.env.valuePlaceholder', 'Value')}
                    className="flex-1"
                  />
                  <Button type="button" size="sm" onClick={() => void handleSaveEdit(key)}>
                    {t('common.save', 'Save')}
                  </Button>
                </div>
              ) : null}
            </div>
          )
        })}

        <div data-settings-row="" className="flex flex-wrap items-center gap-2.5 py-3.5">
          <Input
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            placeholder={t('settings.project.env.keyPlaceholder', 'ENV_NAME')}
            className="w-48"
          />
          <Input
            value={newValue}
            onChange={(e) => setNewValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void handleAdd()
              }
            }}
            placeholder={t('settings.project.env.valuePlaceholder', 'Value')}
            className="min-w-40 flex-1"
          />
          <Button type="button" size="sm" variant="secondary" onClick={() => void handleAdd()}>
            <Plus className="size-3.5" />
            {t('settings.project.env.addAction', 'Add')}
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
