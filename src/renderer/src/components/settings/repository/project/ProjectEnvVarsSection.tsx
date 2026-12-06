import { useEffect, useRef, useState } from 'react'
import { Plus, Upload, Variable } from 'lucide-react'
import { toast } from 'sonner'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  SETTINGS_GROUP_ROW_BLEED_CLASS,
  SettingsGroup,
  SettingsGroupScrollRows
} from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { PROJECT_ENV_NAME_RE, parseDotenvBlock } from './parse-dotenv-block'
import { ProjectEnvVarAddRow } from './ProjectEnvVarAddRow'
import { ProjectEnvVarRow } from './ProjectEnvVarRow'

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
  const latestProjectRef = useRef(project)
  const updateProjectRef = useRef(updateProject)

  useEffect(() => {
    latestProjectRef.current = project
    updateProjectRef.current = updateProject
  }, [project, updateProject])

  const entriesCount = Object.keys(project?.config?.envVars ?? {}).length

  const saveEnvVarsWithTransform = async (
    transform: (currentEnvVars: Record<string, string>) => Record<string, string>
  ): Promise<void> => {
    const latest = latestProjectRef.current
    const updater = updateProjectRef.current
    if (!latest || !updater) {
      return
    }
    const current = latest.config?.envVars ?? {}
    await updater(latest.id, {
      config: {
        ...latest.config,
        envVars: transform(current)
      }
    })
  }

  const importDotenvText = async (text: string): Promise<void> => {
    const { entries: parsed } = parseDotenvBlock(text)
    if (parsed.length === 0) {
      toast.error(
        t('settings.project.env.importEmpty', 'No valid KEY=VALUE pairs found in .env text.')
      )
      return
    }
    const latestEnv = latestProjectRef.current?.config?.envVars ?? {}
    const previousByKey = new Map<string, string | undefined>()
    for (const [key] of parsed) {
      previousByKey.set(key, Object.hasOwn(latestEnv, key) ? latestEnv[key] : undefined)
    }
    setFieldError(null)
    try {
      await saveEnvVarsWithTransform((current) => {
        const next = { ...current }
        for (const [key, val] of parsed) {
          next[key] = val
        }
        return next
      })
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
              void saveEnvVarsWithTransform((current) => {
                const reverted = { ...current }
                for (const [key, prevVal] of previousByKey) {
                  if (prevVal === undefined) {
                    delete reverted[key]
                  } else {
                    reverted[key] = prevVal
                  }
                }
                return reverted
              }).catch((err: unknown) => {
                toast.error(err instanceof Error ? err.message : String(err))
              })
            }
          }
        }
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const importDotenvTextRef = useRef(importDotenvText)
  useEffect(() => {
    importDotenvTextRef.current = importDotenvText
  })

  // Allow pasting a .env block directly onto the empty state when no other input is focused.
  useEffect(() => {
    if (entriesCount > 0 || adding || !project || !updateProject) {
      return
    }
    const handleDocumentPaste = (event: ClipboardEvent): void => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }
      const pasted = event.clipboardData?.getData('text') ?? ''
      if (pasted.includes('=')) {
        event.preventDefault()
        void importDotenvTextRef.current(pasted)
      }
    }
    document.addEventListener('paste', handleDocumentPaste)
    return () => document.removeEventListener('paste', handleDocumentPaste)
  }, [entriesCount, adding, project, updateProject])

  if (!project || !updateProject) {
    return null
  }

  const envVars = project.config?.envVars ?? {}
  const entries = Object.entries(envVars).toSorted(([a], [b]) => a.localeCompare(b))

  const handleAdd = async (keepOpen: boolean): Promise<void> => {
    if (savingKey) {
      return
    }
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
      await saveEnvVarsWithTransform((current) => ({ ...current, [key]: newValue }))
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
    if (savingKey) {
      return
    }
    if (editingValue === (envVars[key] ?? '')) {
      setEditingKey((prev) => (prev === key ? null : prev))
      setEditingValue('')
      return
    }
    setSavingKey(key)
    try {
      const valueToSave = editingValue
      await saveEnvVarsWithTransform((current) => ({ ...current, [key]: valueToSave }))
      setEditingKey((prev) => (prev === key ? null : prev))
      setEditingValue('')
      setSavingKey(null)
    } catch (error) {
      setSavingKey(null)
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const handleRemove = async (key: string): Promise<void> => {
    if (savingKey) {
      return
    }
    const previousValue = envVars[key] ?? ''
    setSavingKey(key)
    try {
      await saveEnvVarsWithTransform((current) => {
        const next = { ...current }
        delete next[key]
        return next
      })
      setEditingKey((prev) => (prev === key ? null : prev))
      setSavingKey(null)
      toast(t('settings.project.env.removedToast', 'Removed {{key}}', { key }), {
        action: {
          label: t('common.undo', 'Undo'),
          onClick: () => {
            void saveEnvVarsWithTransform((current) => ({
              ...current,
              [key]: previousValue
            })).catch((err: unknown) => {
              toast.error(err instanceof Error ? err.message : String(err))
            })
          }
        }
      })
    } catch (error) {
      setSavingKey(null)
      toast.error(error instanceof Error ? error.message : String(error))
    }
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
                void file
                  .text()
                  .then((text) => importDotenvText(text))
                  .catch((err: unknown) => {
                    toast.error(err instanceof Error ? err.message : String(err))
                  })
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
                  anySaving={savingKey !== null}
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
              <ProjectEnvVarAddRow
                newKey={newKey}
                newValue={newValue}
                isSaving={savingKey === '__add__'}
                fieldError={fieldError}
                keyInputRef={keyInputRef}
                valueInputRef={valueInputRef}
                onKeyChange={(next) => {
                  setNewKey(next)
                  if (fieldError) {
                    setFieldError(null)
                  }
                }}
                onValueChange={setNewValue}
                onPasteDotenv={(text) => void importDotenvText(text)}
                onSubmit={(keepOpen) => void handleAdd(keepOpen)}
                onCancel={() => {
                  setAdding(false)
                  setNewKey('')
                  setNewValue('')
                  setFieldError(null)
                }}
              />
            ) : (
              <button
                type="button"
                data-settings-row=""
                data-settings-row-hover=""
                className={`${SETTINGS_GROUP_ROW_BLEED_CLASS} flex w-[calc(100%+2.5rem)] items-center gap-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground`}
                onClick={() => {
                  setAdding(true)
                  setFieldError(null)
                }}
              >
                <Plus className="size-3.5" />
                {t('settings.project.env.addVariable', 'Add variable')}
              </button>
            )}
          </>
        )}
      </SettingsGroup>
    </SearchableSetting>
  )
}
