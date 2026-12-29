import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import type { TaskPaginationActionsModel } from '../task-list/use-mobile-tasks-task-pagination-actions'
import {
  type GitHubProjectPartialFailure,
  type GitHubProjectSettings,
  type GitHubProjectSummary,
  type GitHubProjectViewSummary,
  parseGitHubProjectInput as parseProjectInput
} from './github-project-reference'
import {
  type GitHubProjectIdentity as GitHubProjectRef,
  githubProjectHost,
  githubProjectIdentityKey as githubProjectKey,
  toGitHubProjectIdentity
} from '../../../../src/shared/github/projects/project-identity'
import { useCallback, useRef } from 'react'
import type { GitHubProjectTable } from '../mobile-tasks-view-state-types'
import {
  githubProjectListRead,
  githubProjectRefResolve,
  githubProjectViewListRead,
  githubProjectViewTableRead
} from './mobile-task-project-board-operations'
import type { ProjectBoardRepositories } from './use-project-board-repositories'
import type { ProjectBoardRows } from './use-project-board-rows'
import type { ProjectBoardSettings } from './use-project-board-settings'
import type { ProjectBoardState } from './use-project-board-state'

export function useMobileTasksProjectLoadingActions(
  model: Pick<
    TaskPaginationActionsModel,
    'client' | 'connState' | 'taskStateHydrated' | 'tasksSupported'
  > &
    ProjectBoardState &
    Pick<ProjectBoardRepositories, 'activeGitHubProject' | 'activeGitHubProjectHost'> &
    Pick<ProjectBoardRows, 'activeGitHubProjectViewId'> &
    Pick<ProjectBoardSettings, 'persistGitHubProjectSettings'>
) {
  const {
    activeGitHubProject,
    activeGitHubProjectHost,
    activeGitHubProjectViewId,
    client,
    connState,
    githubProjectPasteInput,
    githubProjectSettings,
    persistGitHubProjectSettings,
    setAppliedGithubProjectSearch,
    setGithubProjectError,
    setGithubProjectLoading,
    setGithubProjectPartialFailures,
    setGithubProjectPasteBusy,
    setGithubProjectPasteError,
    setGithubProjectPasteInput,
    setGithubProjectSearch,
    setGithubProjectTable,
    setGithubProjectViews,
    setGithubProjects,
    setGithubProjectsLoad,
    setPendingGitHubProjectViewSelection,
    setShowGitHubProjectPicker,
    setShowGitHubProjectViewPicker,
    taskStateHydrated,
    tasksSupported
  } = model
  // Each pick bumps this, so a late views reply for an earlier pick cannot overwrite a newer one.
  const projectSelectionRef = useRef(0)
  const projectPickRef = useRef(0)
  const projectAddRef = useRef(0)
  // The same for table loads: only the latest load writes the table, search, views, error and spinner.
  const projectTableLoadRef = useRef(0)
  // Catalog replies may land in any order: only the newest load reports an error, and only a newer good list replaces a list.
  const projectListLoadRef = useRef({ started: 0, landed: 0 })
  const loadGitHubProjects = useCallback(async (): Promise<void> => {
    if (!client || connState !== 'connected' || !tasksSupported) {
      return
    }
    const loads = projectListLoadRef.current
    const load = ++loads.started
    setGithubProjectsLoad('loading')
    setGithubProjectError('')
    setGithubProjectPartialFailures([])
    let result: ReturnType<typeof githubProjectListRead.interpret>
    try {
      result = githubProjectListRead.interpret(await githubProjectListRead.request(client, {}))
      if (!result.ok) {
        throw new Error(result.error.message)
      }
    } catch (err) {
      if (load < loads.started) {
        return
      }
      setGithubProjectsLoad('failed')
      throw err
    }
    if (load === loads.started) {
      setGithubProjectsLoad('idle')
    }
    if (load < loads.landed) {
      return
    }
    loads.landed = load
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires the owner/ownerType/number a project is keyed by plus the `title` the picker search lowercases, and types the rest; `id`, `url` and `source` are declared non-optional by GitHubProjectSummary but absent from the reply main records, so defaulting them here would put bytes in the picker's state the host never sent.
    setGithubProjects(result.projects as GitHubProjectSummary[])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same shape rule for the per-org banner rows.
    setGithubProjectPartialFailures((result.partialFailures ?? []) as GitHubProjectPartialFailure[])
  }, [client, connState, tasksSupported])

  const loadGitHubProjectViews = useCallback(
    async (project: GitHubProjectRef): Promise<GitHubProjectViewSummary[]> => {
      if (!client || connState !== 'connected' || !tasksSupported || !taskStateHydrated) {
        return []
      }
      const reply = await githubProjectViewListRead.request(client, {
        owner: project.owner,
        host: githubProjectHost(project.host),
        ownerType: project.ownerType,
        projectNumber: project.number
      })
      const result = githubProjectViewListRead.interpret(reply)
      if (!result.ok) {
        throw new Error(result.error.message)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires the `id` a view is selected by and types `number`/`name`/`layout` without requiring them, because a layout arm this build has not heard of must reach the "no supported views" test rather than drop the row.
      return result.views as GitHubProjectViewSummary[]
    },
    [client, connState, taskStateHydrated, tasksSupported]
  )

  const loadGitHubProjectTable = useCallback(
    async (options: { force?: boolean; queryOverride?: string } = {}): Promise<void> => {
      const load = ++projectTableLoadRef.current
      if (
        !client ||
        connState !== 'connected' ||
        !tasksSupported ||
        !activeGitHubProject ||
        !activeGitHubProjectViewId
      ) {
        setGithubProjectTable(null)
        // An older load still running no longer clears the spinner.
        setGithubProjectLoading(false)
        return
      }
      setGithubProjectLoading(true)
      setGithubProjectError('')
      try {
        const reply = await githubProjectViewTableRead.request(
          client,
          {
            owner: activeGitHubProject.owner,
            host: activeGitHubProjectHost,
            ownerType: activeGitHubProject.ownerType,
            projectNumber: activeGitHubProject.number,
            viewId: activeGitHubProjectViewId,
            ...(options.queryOverride !== undefined ? { queryOverride: options.queryOverride } : {})
          },
          { timeoutMs: 60_000 }
        )
        if (load !== projectTableLoadRef.current) {
          return
        }
        const result = githubProjectViewTableRead.interpret(reply)
        if (!result.ok) {
          throw new Error(result.error.message)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires `project.id` and the `selectedView` container the five reads below go through; nothing deeper, because the recorded table carries an empty `rows` and a `project` with no owner, so this corpus has no evidence for a deeper requirement.
        const data = result.data as GitHubProjectTable
        setGithubProjectTable(data)
        setGithubProjectSearch(options.queryOverride ?? data.selectedView.filter ?? '')
        setGithubProjectViews((current) =>
          current.some((view) => view.id === data.selectedView.id)
            ? current
            : [
                ...current,
                {
                  id: data.selectedView.id,
                  number: data.selectedView.number,
                  name: data.selectedView.name,
                  layout: data.selectedView.layout
                }
              ]
        )
      } catch (err) {
        if (load !== projectTableLoadRef.current) {
          return
        }
        setGithubProjectTable(null)
        setGithubProjectError(
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.loadProjectViewFailed', 'Failed to load project view')
        )
      } finally {
        if (load === projectTableLoadRef.current) {
          setGithubProjectLoading(false)
        }
      }
    },
    [
      activeGitHubProject,
      activeGitHubProjectHost,
      activeGitHubProjectViewId,
      client,
      connState,
      tasksSupported
    ]
  )

  const commitGitHubProjectView = useCallback(
    (project: GitHubProjectRef, viewId: string, views?: GitHubProjectViewSummary[]): void => {
      const ref = toGitHubProjectIdentity(project)
      const projectKey = githubProjectKey(ref)
      const nextSettings: GitHubProjectSettings = {
        ...githubProjectSettings,
        recent: [
          { ...ref, lastOpenedAt: new Date().toISOString() },
          ...githubProjectSettings.recent.filter((entry) => githubProjectKey(entry) !== projectKey)
        ].slice(0, 10),
        lastViewByProject: {
          ...githubProjectSettings.lastViewByProject,
          [projectKey]: { viewId }
        },
        activeProject: ref
      }
      if (views) {
        setGithubProjectViews(views)
      }
      // A reply for the old project or view must not land between this pick and its own load.
      projectTableLoadRef.current += 1
      persistGitHubProjectSettings(nextSettings)
      setAppliedGithubProjectSearch(undefined)
      setGithubProjectSearch('')
      setGithubProjectTable(null)
    },
    [githubProjectSettings, persistGitHubProjectSettings]
  )

  const selectGitHubProject = useCallback(
    async (
      project: GitHubProjectRef,
      options: { viewNumber?: number; reload?: boolean } = {}
    ): Promise<void> => {
      if (!tasksSupported || !taskStateHydrated) {
        return
      }
      if (!options.reload) {
        projectPickRef.current += 1
      }
      const selection = ++projectSelectionRef.current
      setGithubProjectLoading(true)
      setGithubProjectError('')
      try {
        const views = await loadGitHubProjectViews(project)
        if (selection !== projectSelectionRef.current) {
          return
        }
        const explicitView =
          typeof options.viewNumber === 'number'
            ? views.find((view) => view.number === options.viewNumber)
            : undefined
        if (explicitView && explicitView.layout !== 'TABLE_LAYOUT') {
          throw new Error(
            translate(
              'tasks.githubProjectPickers.unsupportedLayout',
              "Orca doesn't support this GitHub Project layout yet."
            )
          )
        }
        // A remembered Board or Roadmap view (desktop renders those) cannot open here.
        const rememberedViewId =
          options.viewNumber === undefined
            ? githubProjectSettings.lastViewByProject[githubProjectKey(project)]?.viewId
            : undefined
        const selectedView =
          explicitView ??
          views.find((view) => view.id === rememberedViewId && view.layout === 'TABLE_LAYOUT')
        if (selectedView) {
          commitGitHubProjectView(project, selectedView.id, views)
          return
        }
        if (!views.some((view) => view.layout === 'TABLE_LAYOUT')) {
          throw new Error(
            translate('tasks.projectBoard.noSupportedViews', 'This project has no supported views.')
          )
        }
        // Ask for a view, matching desktop: never silently choose the first table.
        setPendingGitHubProjectViewSelection({ project, views })
        setShowGitHubProjectViewPicker(true)
      } catch (err) {
        if (selection === projectSelectionRef.current) {
          setGithubProjectError(
            err instanceof Error
              ? err.message
              : translate('tasks.projectBoard.selectProjectFailed', 'Failed to select project')
          )
        }
      } finally {
        if (selection === projectSelectionRef.current) {
          setGithubProjectLoading(false)
        }
      }
    },
    [
      commitGitHubProjectView,
      githubProjectSettings,
      loadGitHubProjectViews,
      taskStateHydrated,
      tasksSupported
    ]
  )

  const resolveGitHubProjectFromInput = useCallback(async (): Promise<void> => {
    if (!client || connState !== 'connected' || !tasksSupported || !taskStateHydrated) {
      return
    }
    const input = githubProjectPasteInput.trim()
    const parsed = parseProjectInput(input)
    if (!parsed) {
      setGithubProjectPasteError(
        translate(
          'tasks.projectBoard.expectedProjectUrlOrOwnerNumber',
          'Expected a project URL or owner/number.'
        )
      )
      return
    }
    const pick = projectPickRef.current
    const add = ++projectAddRef.current
    setGithubProjectPasteBusy(true)
    setGithubProjectPasteError('')
    setGithubProjectError('')
    try {
      const reply = await githubProjectRefResolve.request(client, {
        input,
        host: githubProjectHost(parsed.host)
      })
      const result = githubProjectRefResolve.interpret(reply)
      if (!result.ok) {
        setGithubProjectPasteError(result.error.message)
        return
      }
      // A project picked or submitted while this one was looked up is the newer choice.
      if (pick !== projectPickRef.current || add !== projectAddRef.current) {
        return
      }
      setGithubProjectPasteInput('')
      setShowGitHubProjectPicker(false)
      await selectGitHubProject(
        {
          owner: result.owner,
          ownerType: result.ownerType,
          number: result.number,
          host: githubProjectHost(result.host ?? parsed.host)
        },
        { viewNumber: result.viewNumber }
      )
    } catch (err) {
      triggerError()
      setGithubProjectPasteError(
        err instanceof Error
          ? err.message
          : translate('tasks.projectBoard.addProjectFailed', 'Failed to add project.')
      )
    } finally {
      if (add === projectAddRef.current) {
        setGithubProjectPasteBusy(false)
      }
    }
  }, [
    client,
    connState,
    githubProjectPasteInput,
    selectGitHubProject,
    taskStateHydrated,
    tasksSupported
  ])

  return {
    loadGitHubProjects,
    loadGitHubProjectViews,
    loadGitHubProjectTable,
    commitGitHubProjectView,
    selectGitHubProject,
    resolveGitHubProjectFromInput
  }
}
