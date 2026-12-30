import { useRef, useState } from 'react'
import { Plus, Upload, Variable } from 'lucide-react'
import { toast } from 'sonner'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { Button } from '../../../ui/button'
import {
  SETTINGS_GROUP_ROW_BLEED_CLASS,
  SettingsGroup,
  SettingsGroupScrollRows
} from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { PROJECT_ENV_NAME_RE, parseDotenvBlock } from './parse-dotenv-block'
import { reservedProjectEnvNamesText } from './reserved-project-env-names-text'
import { isAllowedProjectEnvName } from '#shared/project/project-env-names'
import { saveProjectEnvChanges, type EnvChange } from './project-env-writes'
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
  if (!project || !updateProject) {
    return null
  }

  const saveChanges = async (changes: EnvChange[]): Promise<EnvChange[]> => {
    const undo = await saveProjectEnvChanges(
      project.id,
      changes,
      () => useAppStore.getState().projects.find((entry) => entry.id === project.id),
      updateProject
    )
    if (!undo) {
      throw new Error(
        t('settings.project.env.saveError', 'Could not save environment variables. Try again.')
      )
    }
    return undo
  }

  const undoAction = (changes: EnvChange[]) => ({
    label: t('common.undo', 'Undo'),
    onClick: () => {
      void saveChanges(changes).catch((err: unknown) => {
        toast.error(errorMessage(err))
      })
    }
  })

  const importDotenvText = async (text: string, source: 'file' | 'paste'): Promise<void> => {
    const { entries: found } = parseDotenvBlock(text)
    const parsed = found.filter(([key]) => isAllowedProjectEnvName(key))
    const reservedText = reservedProjectEnvNamesText(
      found.map(([key]) => key),
      t
    )
    if (parsed.length === 0) {
      const message =
        reservedText ??
        t('settings.project.env.importEmpty', 'No valid KEY=VALUE pairs found in .env text.')
      if (source === 'paste') {
        setFieldError(message)
      } else {
        toast.error(message)
      }
      return
    }
    setFieldError(null)
    try {
      const undo = await saveChanges(parsed.map(([key, value]) => ({ key, value })))
      if (source === 'paste') {
        setNewKey('')
        setNewValue('')
        setAdding(false)
      }
      toast.success(
        parsed.length === 1
          ? t('settings.project.env.importedOne', 'Added 1 variable')
          : t('settings.project.env.importedMany', 'Added {{count}} variables', {
              count: parsed.length
            }),
        {
          description: reservedText ?? undefined,
          action: undo.length ? undoAction(undo) : undefined
        }
      )
    } catch (error) {
      toast.error(errorMessage(error))
    }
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
    const reservedText = reservedProjectEnvNamesText([key], t)
    if (reservedText) {
      setFieldError(reservedText)
      return
    }
    const existing = Object.keys(envVars).find((name) => name.toUpperCase() === key)
    if (existing !== undefined) {
      setFieldError(
        t('settings.project.env.duplicateName', '{{key}} already exists', { key: existing })
      )
      return
    }
    setFieldError(null)
    setSavingKey('__add__')
    try {
      await saveChanges([{ key, value: newValue }])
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
      setFieldError(errorMessage(error))
    }
  }

  const handleStartEdit = (key: string, value: string): void => {
    setEditingKey(key)
    setEditingValue(value)
  }

  const handleCancelEdit = (): void => {
    setEditingKey(null)
    setEditingValue('')
  }

  const handleSaveEdit = async (key: string, value: string): Promise<void> => {
    if (savingKey) {
      return
    }
    if (value === (envVars[key] ?? '')) {
      setEditingKey((prev) => (prev === key ? null : prev))
      setEditingValue('')
      return
    }
    setSavingKey(key)
    try {
      await saveChanges([{ key, value }])
      setEditingKey((prev) => (prev === key ? null : prev))
      setEditingValue('')
      setSavingKey(null)
    } catch (error) {
      setSavingKey(null)
      toast.error(errorMessage(error))
    }
  }

  const handleRemove = async (key: string): Promise<void> => {
    if (savingKey) {
      return
    }
    setSavingKey(key)
    try {
      const undo = await saveChanges([{ key, value: undefined }])
      setEditingKey((prev) => (prev === key ? null : prev))
      setSavingKey(null)
      if (undo.length) {
        toast(t('settings.project.env.removedToast', 'Removed {{key}}', { key }), {
          action: undoAction(undo)
        })
      }
    } catch (error) {
      setSavingKey(null)
      toast.error(errorMessage(error))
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
      keywords={searchKeywords(
        [
          ['auto.components.settings.repository.search.0a3a582794', 'env', { aliases: ['dotenv'] }],
          ['auto.components.settings.runtime.environments.search.ebd5369acf', 'environment'],
          ['settings.project.env.title', 'Environment variables'],
          ['settings.project.search.variables', 'variables'],
          ['auto.components.settings.agents.search.042c551bc5', 'config']
        ],
        t
      )}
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
                  .then((text) => importDotenvText(text, 'file'))
                  .catch((err: unknown) => {
                    toast.error(errorMessage(err))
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
          </div>
        ) : (
          <>
            <SettingsGroupScrollRows rowCount={entries.length} label={sectionTitle}>
              {entries.map(([key, value]) => (
                <ProjectEnvVarRow
                  key={key}
                  envKey={key}
                  value={value}
                  isSaving={savingKey === key}
                  anySaving={savingKey !== null}
                  editingValue={editingKey === key ? editingValue : undefined}
                  onEditingValueChange={setEditingValue}
                  onStartEdit={handleStartEdit}
                  onCancelEdit={handleCancelEdit}
                  onSaveEdit={handleSaveEdit}
                  onRemove={handleRemove}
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
                onPasteDotenv={(text) => void importDotenvText(text, 'paste')}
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
