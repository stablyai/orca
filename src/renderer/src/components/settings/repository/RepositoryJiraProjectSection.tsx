import { useMemo, useRef, useState } from 'react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { JiraProjectReference } from '../../../../../shared/jira/jira-project-reference'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import { useAppStore } from '@/store/index'
import { useJiraProjectInventory } from '../../task-page/jira/project-selection/use-jira-project-inventory'
import { JiraProjectPicker } from '../../task-page/jira/project-selection/jira-project-picker'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { searchKeywords } from '../search/settings-search-keywords'
import { useTranslate } from '@/i18n/use-translate'

export function RepositoryJiraProjectSection({
  repo,
  updateRepo,
  forceVisible
}: {
  repo: Repo
  updateRepo: (id: string, updates: { defaultJiraProject: JiraProjectReference | null }) => unknown
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRepoExecutionHostId(repo)
  const source = useMemo(() => taskSourceRuntimeTarget({ hostId }), [hostId])
  const inventory = useJiraProjectInventory(source, true)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const applyProject = async (project: JiraProjectReference | null) => {
    if (savingRef.current) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setError(null)
    try {
      const result = await updateRepo(repo.id, { defaultJiraProject: project })
      if (result === false) {
        throw new Error(
          t(
            'components.RepositoryJiraProjectSection.saveFailed',
            'Could not save the default Jira project.'
          )
        )
      }
      const echoed = useAppStore
        .getState()
        .repos.find(
          (entry) => entry.id === repo.id && getRepoExecutionHostId(entry) === hostId
        )?.defaultJiraProject
      if (
        (echoed?.id ?? null) !== (project?.id ?? null) ||
        (echoed?.siteId ?? null) !== (project?.siteId ?? null)
      ) {
        throw new Error(
          t(
            'components.RepositoryJiraProjectSection.runtimeUpdate',
            'Update this runtime to save a default Jira project.'
          )
        )
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  const label = t('components.RepositoryJiraProjectSection.title', 'Default Jira project')
  return (
    <SearchableSetting
      title={label}
      description={t(
        'components.RepositoryJiraProjectSection.description',
        'Default Jira project for Tasks and issue selection. Override per worktree.'
      )}
      keywords={searchKeywords(
        [
          { key: 'components.RepositoryJiraProjectSection.keywordJira', fallback: 'jira' },
          { key: 'auto.components.settings.repository.search.6469de5368', fallback: 'project' },
          repo.displayName
        ],
        t
      )}
      forceVisible={forceVisible}
      className="space-y-2 py-3"
    >
      <p className="text-sm font-semibold">{label}</p>
      <JiraProjectPicker
        projects={inventory.projects}
        value={repo.defaultJiraProject ?? null}
        onChange={(project) => void applyProject(project)}
        label={label}
        emptyLabel={t('components.RepositoryJiraProjectSection.none', 'No default project')}
        disabled={inventory.loading || saving}
      />
      {!inventory.loading && !inventory.connected && !inventory.error ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.RepositoryJiraProjectSection.connect',
            'Connect Jira in Integrations to choose a project.'
          )}
        </p>
      ) : null}
      {error || inventory.error ? (
        <p role="alert" className="text-xs text-destructive">
          {error ?? inventory.error}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
