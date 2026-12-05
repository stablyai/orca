import { useRef, useState } from 'react'
import { Check, Plus, Upload, Variable, X } from 'lucide-react'
import { toast } from 'sonner'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import {
  SETTINGS_GROUP_ROW_BLEED_CLASS,
  SettingsGroup,
  SettingsGroupScrollRows
} from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { PROJECT_ENV_NAME_RE, parseDotenvBlock } from './parse-dotenv-block'
import { ProjectEnvVarRow } from './ProjectEnvVarRow'
import { ProjectKeyValueRow } from './ProjectKeyValueRow'

type ProjectEnvVarsSectionProps = {
  project: Project | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  forceVisible?: boolean
}

export function ProjectEnvVarsSection({
  project,
  updateProject,
  forceVisible = false
}: ProjectEnvVarsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const [adding, setAdding] = useState(false)
  const [newKey, setNewKey] = useState('')
  const [newValue, setNewValue] = useState('')
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editingValue, setEditingValue] = useState('')
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const keyInputRef = useRef<HTMLInputElement>(null)
  const valueInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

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

  const importDotenvText = async (text: string): Promise<void> => {
    const { entries: parsed } = parseDotenvBlock(text)
    if (parsed.length === 0) {
      setFieldError(
        t('settings.project.env.importEmpty', 'No valid KEY=VALUE pairs found in .env text.')
      )
      return
    }
    const previous = { ...envVars }
    const next = { ...envVars }
    for (const [key, val] of parsed) {
      next[key] = val
    }
    setFieldError(null)
    await saveEnvVars(next)
    setNewKey('')
    setNewValue('')
    setAdding(false)
    toast.success(
      parsed.length === 1
        ? t('settings.project.env.importedOne', 'Added 1 variable')
        : t('settings.project.env.importedMany', 'Added {{count}} variables', {
            count: parsed.length
          }),
      {
        action: {
          label: t('common.undo', 'Undo'),
          onClick: () => {
            void saveEnvVars(previous)
          }
        }
      }
    )
  }

  const handleAdd = async (keepOpen: boolean): Promise<void> => {
    const key = newKey.trim().toUpperCase()
    if (!PROJECT_ENV_NAME_RE.test(key)) {
      setFieldError(t('settings.project.env.invalidNameShort', 'Use A–Z, 0–9, and _'))
      return
    }
    if (Object.hasOwn(envVars, key)) {
      setFieldError(t('settings.project.env.duplicateName', '{{key}} already exists', { key }))
      return
    }
    setFieldError(null)
    setSavingKey('__add__')
    try {
      await saveEnvVars({ ...envVars, [key]: newValue })
      setNewKey('')
      setNewValue('')
      if (keepOpen) {
        requestAnimationFrame(() => keyInputRef.current?.focus())
      } else {
        setAdding(false)
      }
      setSavingKey(null)
    } catch (error) {
      setSavingKey(null)
      setFieldError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleSaveEdit = async (key: string): Promise<void> => {
    if (editingValue === (envVars[key] ?? '')) {
      setEditingKey(null)
      setEditingValue('')
      return
    }
    setSavingKey(key)
    try {
      await saveEnvVars({ ...envVars, [key]: editingValue })
      setEditingKey(null)
      setEditingValue('')
      setSavingKey(null)
    } catch (error) {
      setSavingKey(null)
      setFieldError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleRemove = async (key: string): Promise<void> => {
    const previous = { ...envVars }
    const next = { ...envVars }
    delete next[key]
    await saveEnvVars(next)
    if (editingKey === key) {
      setEditingKey(null)
      setEditingValue('')
    }
    toast(t('settings.project.env.removedToast', 'Removed {{key}}', { key }), {
      action: {
        label: t('common.undo', 'Undo'),
        onClick: () => {
          void saveEnvVars(previous)
        }
      }
    })
  }

  const sectionTitle = t('settings.project.env.title', 'Environment variables')
  const sectionDescription = t(
    'settings.project.env.descriptionShort',
    'Non-secret values for terminals, agents, and hooks.'
  )

  return (
    <SearchableSetting
      title={sectionTitle}
      description={sectionDescription}
      keywords={['env', 'environment', 'environment variables', 'variables', 'config', 'dotenv']}
      forceVisible={forceVisible}
    >
      <SettingsGroup
        title={
          <span className="inline-flex items-center gap-2">
            <Variable className="size-4 text-muted-foreground" />
            {sectionTitle}
          </span>
        }
        description={sectionDescription}
        action={
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept=".env,.txt,text/plain"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (!file) {
                  return
                }
                void file.text().then((text) => importDotenvText(text))
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="size-3.5" />
              {t('settings.project.env.importDotenv', 'Import .env')}
            </Button>
          </>
        }
      >
        {entries.length === 0 && !adding ? (
          <div data-settings-row="" className="flex flex-col items-center gap-2 py-6 text-center">
            <p className="text-sm text-muted-foreground">
              {t('settings.project.env.emptyState', 'No variables yet')}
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
              {t('settings.project.env.addVariable', 'Add variable')}
            </Button>
            <p className="text-2xs text-muted-foreground">
              {t('settings.project.env.pasteHint', 'or paste a .env block')}
            </p>
          </div>
        ) : (
          <>
            <SettingsGroupScrollRows rowCount={entries.length} label={sectionTitle}>
              {entries.map(([key, value]) => (
                <ProjectEnvVarRow
                  key={key}
                  envKey={key}
                  value={value}
                  isEditing={editingKey === key}
                  isSaving={savingKey === key}
                  editingValue={editingValue}
                  onEditingValueChange={setEditingValue}
                  onStartEdit={() => {
                    setEditingKey(key)
                    setEditingValue(value)
                  }}
                  onCancelEdit={() => {
                    setEditingKey(null)
                    setEditingValue('')
                  }}
                  onSaveEdit={() => void handleSaveEdit(key)}
                  onRemove={() => void handleRemove(key)}
                />
              ))}
            </SettingsGroupScrollRows>

            {adding ? (
              <ProjectKeyValueRow
                label={
                  <Input
                    ref={keyInputRef}
                    value={newKey}
                    disabled={savingKey === '__add__'}
                    autoFocus
                    aria-invalid={Boolean(fieldError)}
                    onChange={(e) => {
                      setNewKey(e.target.value.toUpperCase())
                      if (fieldError) {
                        setFieldError(null)
                      }
                    }}
                    onPaste={(e) => {
                      const pasted = e.clipboardData.getData('text')
                      if (pasted.includes('=') || pasted.includes('\n')) {
                        e.preventDefault()
                        void importDotenvText(pasted)
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        valueInputRef.current?.focus()
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setAdding(false)
                        setNewKey('')
                        setNewValue('')
                        setFieldError(null)
                      }
                    }}
                    placeholder={t('settings.project.env.keyPlaceholder', 'ENV_NAME')}
                    variant="code"
                    density="compact"
                  />
                }
                value={
                  <Input
                    ref={valueInputRef}
                    value={newValue}
                    disabled={savingKey === '__add__'}
                    onChange={(e) => setNewValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void handleAdd(true)
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setAdding(false)
                        setNewKey('')
                        setNewValue('')
                        setFieldError(null)
                      }
                    }}
                    placeholder={t('settings.project.env.valuePlaceholder', 'Value')}
                    variant="code"
                    density="compact"
                  />
                }
                actions={
                  <>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={savingKey === '__add__'}
                      aria-label={t('common.save', 'Save')}
                      onClick={() => void handleAdd(false)}
                    >
                      <Check className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={savingKey === '__add__'}
                      aria-label={t('common.cancel', 'Cancel')}
                      onClick={() => {
                        setAdding(false)
                        setNewKey('')
                        setNewValue('')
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
                  {t('settings.project.env.addVariable', 'Add variable')}
                </button>
              </div>
            )}
          </>
        )}
      </SettingsGroup>
    </SearchableSetting>
  )
}
