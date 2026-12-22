import { useMemo, useState } from 'react'
import { FolderRoot, GitBranch } from 'lucide-react'
import type {
  Project,
  ProjectConfig,
  ProjectMember,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import {
  normalizeProjectAgentCwdRelativePath,
  resolveProjectAgentCwdMemberPaths
} from '../../../../../../shared/project/task-folder/project-agent-cwd'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'

const TASK_ROOT_SENTINEL = '__task_root__'

type ProjectAgentCwdSettingProps = {
  repoId: string
  project: Project
  members: readonly ProjectMember[]
  updateProject: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => Promise<unknown> | void
  forceVisible?: boolean
}

export function ProjectAgentCwdSetting({
  repoId,
  project,
  members,
  updateProject,
  forceVisible = false
}: ProjectAgentCwdSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const taskFolderMembers = useAppStoreEntry(
    'worktreesByRepo',
    repoId,
    (worktrees) =>
      worktrees?.find((worktree) => worktree.taskFolderMembers?.length)?.taskFolderMembers
  )

  const configuredAgentCwd = normalizeProjectAgentCwdRelativePath(project.config?.agentCwd)
  const gitMembers = useMemo(() => members.filter((member) => member.kind === 'git'), [members])
  const showPicker = (members.length > 1 && gitMembers.length > 0) || configuredAgentCwd !== null

  const options = useMemo(() => {
    const resolvedPaths = resolveProjectAgentCwdMemberPaths(members, taskFolderMembers)
    return gitMembers
      .map((member) => {
        const relativePath = resolvedPaths.get(member.id)
        return relativePath ? { member, relativePath } : null
      })
      .filter((entry): entry is { member: ProjectMember; relativePath: string } => entry !== null)
  }, [gitMembers, members, taskFolderMembers])

  if (!showPicker) {
    return null
  }

  const hasMatchingOption =
    configuredAgentCwd !== null &&
    options.some((option) => option.relativePath === configuredAgentCwd)
  const selectValue = configuredAgentCwd ?? TASK_ROOT_SENTINEL

  const title = t('settings.project.agentCwd.title', 'Default agent directory')
  const description = t(
    'settings.project.agentCwd.description',
    'Start, restart, and resume agents in this repository inside each task root.'
  )

  const handleChange = (nextValue: string): void => {
    const nextAgentCwd = nextValue === TASK_ROOT_SENTINEL ? undefined : nextValue
    if (nextAgentCwd === (configuredAgentCwd ?? undefined)) {
      return
    }
    const latestProject =
      useAppStore.getState().projects.find((entry) => entry.id === project.id) ?? project
    const nextConfig: ProjectConfig = { ...latestProject.config }
    if (nextAgentCwd) {
      nextConfig.agentCwd = nextAgentCwd
    } else {
      delete nextConfig.agentCwd
    }

    setSaving(true)
    setErrorText(null)
    // Send {} instead of undefined when clearing the last key so IPC/RPC validation keeps `config` in updates.
    void Promise.resolve(updateProject(project.id, { config: nextConfig })).then(
      (result) => {
        setSaving(false)
        if (result === false) {
          setErrorText(
            t(
              'settings.project.agentCwd.saveFailed',
              'Could not save default agent directory. Try again.'
            )
          )
        }
      },
      (error: unknown) => {
        setErrorText(error instanceof Error ? error.message : String(error))
        setSaving(false)
      }
    )
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={searchKeywords(
        [
          { key: 'settings.project.search.agentCwd', fallback: 'agent cwd' },
          { key: 'settings.project.search.workingDirectory', fallback: 'working directory' },
          { key: 'settings.project.search.multiRepo', fallback: 'multi-repo' },
          { key: 'settings.project.search.taskRoot', fallback: 'task root' }
        ],
        t
      )}
      forceVisible={forceVisible}
    >
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card/60 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm font-medium text-foreground">{title}</div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <Select value={selectValue} onValueChange={handleChange} disabled={saving}>
          <SelectTrigger size="sm" aria-label={title} className="w-full shrink-0 sm:w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value={TASK_ROOT_SENTINEL}>
              <FolderRoot className="size-3.5 text-muted-foreground" />
              <span>{t('settings.project.agentCwd.taskRoot', 'Task root (default)')}</span>
            </SelectItem>
            {options.map(({ member, relativePath }) => (
              <SelectItem key={member.id} value={relativePath}>
                <GitBranch className="size-3.5 text-muted-foreground" />
                <span className="truncate">{member.displayName}</span>
                {relativePath !== member.displayName ? (
                  <span className="truncate font-mono text-2xs text-muted-foreground">
                    {relativePath}
                  </span>
                ) : null}
              </SelectItem>
            ))}
            {configuredAgentCwd && !hasMatchingOption ? (
              <SelectItem value={configuredAgentCwd}>
                <GitBranch className="size-3.5 text-muted-foreground" />
                <span className="truncate font-mono">{configuredAgentCwd}</span>
              </SelectItem>
            ) : null}
          </SelectContent>
        </Select>
      </div>
      {errorText ? (
        <p role="alert" className="text-xs text-destructive">
          {errorText}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
