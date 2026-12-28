import { useId, useRef, useState } from 'react'
import { FileText } from 'lucide-react'
import type { Project, ProjectUpdateArgs } from '#shared/project/project-types'
import { checkProjectInstructionsPath } from '#shared/project/config/project-instructions-path'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { Label } from '../../../ui/label'
import { useFieldError } from '../../../ui/field-error'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { RepoSettingsDraftInput } from '../RepositorySettingsDraftInput'

// Blur saves can overlap; serialize per project across mounts.
const pendingWrites = new Map<string, Promise<void>>()

type ProjectInstructionsSectionProps = {
  project: Project | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  forceVisible?: boolean
}

export function ProjectInstructionsSection({
  project,
  updateProject,
  forceVisible = false
}: ProjectInstructionsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const inputId = useId()
  const editedProjectRef = useRef<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fieldError = useFieldError(error)
  if (!project || !updateProject) {
    return null
  }

  const storedPath = project.config?.instructionsPath?.trim() ?? ''

  const save = async (typed: string): Promise<void> => {
    const check = checkProjectInstructionsPath(typed)
    if (!check.ok) {
      setError(
        check.reason === 'absolute'
          ? t(
              'settings.project.instructions.absoluteError',
              'Use a path relative to the project, such as AGENTS.md.'
            )
          : t(
              'settings.project.instructions.outsideError',
              'Enter the path of a file inside the project, such as AGENTS.md.'
            )
      )
      return
    }
    setError(null)
    try {
      // Queued so a second blur builds on the first save's result, not on the config before it.
      const saved = await runKeyedSerializedOperation(pendingWrites, project.id, async () => {
        const latest =
          useAppStore.getState().projects.find((entry) => entry.id === project.id) ?? project
        if (check.path === (latest.config?.instructionsPath?.trim() || undefined)) {
          return true
        }
        // The cross-host config merge keeps a key the newer side omits, so a clear is saved as ''.
        const config = { ...latest.config, instructionsPath: check.path ?? '' }
        return updateProject(project.id, { config })
      })
      if (saved === false) {
        setError(t('sessionHistory.settings.saveError', 'Could not save. Try again.'))
      }
    } catch {
      setError(t('sessionHistory.settings.saveError', 'Could not save. Try again.'))
    }
  }

  const sectionTitle = t('settings.project.instructions.title', 'Bot instructions')
  const sectionDescription = t(
    'settings.project.instructions.description',
    'A file of shared instructions for every bot bound to this project.'
  )

  return (
    <SearchableSetting
      title={sectionTitle}
      description={sectionDescription}
      keywords={searchKeywords(
        [
          ['settings.project.instructions.title', 'Bot instructions'],
          ['settings.project.instructions.label', 'Instructions file'],
          ['settings.project.search.bots', 'bots'],
          ['settings.project.search.prompt', 'prompt'],
          ['settings.project.search.agentsMd', 'AGENTS.md', { englishOnly: true }]
        ],
        t
      )}
      forceVisible={forceVisible}
    >
      <SettingsGroup
        title={
          <span className="inline-flex items-center gap-2">
            <FileText className="size-4 text-muted-foreground" />
            {sectionTitle}
          </span>
        }
        description={sectionDescription}
      >
        <div data-settings-row="" className="space-y-2 py-3.5">
          <Label htmlFor={inputId} variant="settings">
            {t('settings.project.instructions.label', 'Instructions file')}
          </Label>
          <RepoSettingsDraftInput
            id={inputId}
            repoId={project.id}
            storeValue={storedPath}
            placeholder={t('settings.project.instructions.placeholder', 'AGENTS.md')}
            variant="code"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onTextChange={() => {
              editedProjectRef.current = project.id
              if (error) {
                setError(null)
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.currentTarget.blur()
              }
            }}
            onBlur={(event) => {
              // A visit without an edit saves nothing.
              if (editedProjectRef.current !== project.id) {
                return
              }
              void save(event.currentTarget.value)
            }}
            className="h-9 text-sm"
            {...fieldError.props}
          />
          {fieldError.hint}
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.project.instructions.help',
              'Path relative to the first repository or folder, in the order listed under Repositories & folders, that is on the bot’s computer. Bots read the file when a chat starts. It must be a regular file, not a symlink. Leave blank for none.'
            )}
          </p>
        </div>
      </SettingsGroup>
    </SearchableSetting>
  )
}
