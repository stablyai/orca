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
} from '#shared/github/projects/project-identity'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { GitHubProjectTable } from '../mobile-tasks-view-state-types'
import {
  githubProjectListRead,
  githubProjectRefResolve,
  githubProjectViewListRead,
  githubProjectViewTableRead
} from './mobile-task-project-board-operations'
import { failedWithConnection } from '../../transport/rpc/lost-reply'
import type { ProjectBoardRepositories } from './use-project-board-repositories'
import type { ProjectBoardRows } from './use-project-board-rows'
import type { ProjectBoardSettings } from './use-project-board-settings'
import type { ProjectBoardState } from './use-project-board-state'

function addProjectFailureMessage(err?: unknown): string {
  return (
    (err instanceof Error && err.message) ||
    translate('tasks.projectBoard.addProjectFailed', 'Failed to add project.')
  )
}

function selectedProjectView(
  views: readonly GitHubProjectViewSummary[],
  viewNumber: number | undefined,
  rememberedViewId: string | undefined
): GitHubProjectViewSummary | undefined {
  // A remembered Board or Roadmap view (desktop renders those) cannot open here.
  const view =
    viewNumber === undefined
      ? views.find(
          (candidate) => candidate.id === rememberedViewId && candidate.layout === 'TABLE_LAYOUT'
        )
      : views.find((candidate) => candidate.number === viewNumber)
  if (view && view.layout !== 'TABLE_LAYOUT') {
    throw new Error(
      translate(
        'tasks.githubProjectPickers.unsupportedLayout',
        "Orca doesn't support this GitHub Project layout yet."
      )
    )
  }
  if (!view && !views.some((candidate) => candidate.layout === 'TABLE_LAYOUT')) {
    throw new Error(
      translate('tasks.projectBoard.noSupportedViews', 'This project has no supported views.')
    )
  }
  return view
}

function settingsWithProjectView(
  settings: GitHubProjectSettings,
  project: GitHubProjectRef,
  viewId: string
): GitHubProjectSettings {
  const ref = toGitHubProjectIdentity(project)
  const projectKey = githubProjectKey(ref)
  return {
    ...settings,
    recent: [
      { ...ref, lastOpenedAt: new Date().toISOString() },
      ...settings.recent.filter((entry) => githubProjectKey(entry) !== projectKey)
    ].slice(0, 10),
    lastViewByProject: {
      ...settings.lastViewByProject,
      [projectKey]: { viewId }
    },
    activeProject: ref
  }
}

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
  const [loadingTable, setLoadingTable] = useState<'load' | 'refresh' | null>(null)
  const [loadingViews, setLoadingViews] = useState(false)
  const projectSelectionRef = useRef<{ activeLookupKey?: string } | null>(null)
  const projectAddRef = useRef<symbol | null>(null)
  // The picked project whose views could not be read, for Refresh and Retry.
  const failedPickRef = useRef<GitHubProjectRef | null>(null)
  // Only the latest table load may write the table, search, views, error and spinner.
  const projectTableLoadRef = useRef(0)
  const shownBoardRef = useRef('')
  const clearActiveGitHubProject = useCallback(() => {
    projectTableLoadRef.current += 1
    projectSelectionRef.current = null
    failedPickRef.current = null
    setGithubProjectTable(null)
    setLoadingTable(null)
    setLoadingViews(false)
    setGithubProjectError('')
  }, [])

  // A pin change during a views lookup belongs to the settings we save when the reply arrives.
  const latest = useRef({ client, settings: githubProjectSettings })
  const projectListLoadRef = useRef({ started: 0, landed: 0 })
  useLayoutEffect(() => {
    latest.current = { client, settings: githubProjectSettings }
  }, [client, githubProjectSettings])
  useLayoutEffect(() => {
    return () => {
      projectListLoadRef.current = { started: 0, landed: 0 }
      latest.current.client = null
      projectAddRef.current = null
      failedPickRef.current = null
    }
  }, [client])

  // Catalog replies may land in any order: only the newest load reports an error, and only a newer good list replaces a list.
  const loadGitHubProjects = useCallback(async (): Promise<void> => {
    if (!client || connState !== 'connected' || !tasksSupported) {
      return
    }
    const loads = projectListLoadRef.current
    const load = ++loads.started
    setGithubProjectsLoad('loading')
    setGithubProjectPartialFailures([])
    let result: ReturnType<typeof githubProjectListRead.interpret>
    try {
      result = githubProjectListRead.interpret(await githubProjectListRead.request(client, {}))
      if (!result.ok) {
        throw new Error(result.error.message)
      }
    } catch (err) {
      if (loads === projectListLoadRef.current && load === loads.started) {
        setGithubProjectsLoad({
          error:
            (err instanceof Error && err.message) ||
            translate('tasks.githubProjectPickers.loadFailed', 'Failed to load projects')
        })
      }
      return
    }
    if (loads !== projectListLoadRef.current || load < loads.landed) {
      return
    }
    if (load === loads.started) {
      setGithubProjectsLoad('idle')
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
    async (queryOverride?: string): Promise<void> => {
      if (!client || connState !== 'connected' || !tasksSupported) {
        return
      }
      const load = ++projectTableLoadRef.current
      if (!activeGitHubProject || !activeGitHubProjectViewId) {
        setGithubProjectTable(null)
        // An older load still running no longer clears the spinner.
        setLoadingTable(null)
        return
      }
      const board = JSON.stringify([
        githubProjectKey(activeGitHubProject),
        activeGitHubProjectViewId,
        queryOverride
      ])
      // Read again, by a refresh or after a drop, a board stays up meanwhile and when that fails.
      const again = shownBoardRef.current === board
      setLoadingTable(again ? 'refresh' : 'load')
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
            ...(queryOverride !== undefined ? { queryOverride } : {})
          },
          { timeoutMs: 60_000 }
        )
        if (load !== projectTableLoadRef.current || latest.current.client !== client) {
          return
        }
        const result = githubProjectViewTableRead.interpret(reply)
        if (!result.ok) {
          throw new Error(result.error.message)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires `project.id` and the `selectedView` container the five reads below go through; nothing deeper, because the recorded table carries an empty `rows` and a `project` with no owner, so this corpus has no evidence for a deeper requirement.
        const data = result.data as GitHubProjectTable
        shownBoardRef.current = board
        setGithubProjectTable(data)
        setGithubProjectSearch(queryOverride ?? data.selectedView.filter ?? '')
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
        const dropped = await failedWithConnection(client)
        if (load !== projectTableLoadRef.current || latest.current.client !== client) {
          return
        }
        if (!again) {
          setGithubProjectTable(null)
        }
        if (dropped) {
          return
        }
        setGithubProjectError(
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.loadProjectViewFailed', 'Failed to load project view')
        )
      } finally {
        if (load === projectTableLoadRef.current) {
          setLoadingTable(null)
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
      if (views) {
        setGithubProjectViews(views)
      }
      // A reply for the old project or view must not land between this pick and its own load.
      clearActiveGitHubProject()
      setShowGitHubProjectViewPicker(false)
      setPendingGitHubProjectViewSelection(null)
      persistGitHubProjectSettings(
        settingsWithProjectView(latest.current.settings, project, viewId)
      )
      setAppliedGithubProjectSearch(undefined)
      setGithubProjectSearch('')
    },
    [clearActiveGitHubProject, persistGitHubProjectSettings]
  )

  const selectGitHubProject = useCallback(
    async (
      project: GitHubProjectRef,
      source?: 'active' | { viewNumber?: number; request: symbol }
    ): Promise<boolean> => {
      if (!tasksSupported || !taskStateHydrated) {
        return false
      }
      const key = githubProjectKey(project)
      const paste = source === 'active' ? undefined : source
      const selection = {
        activeLookupKey: source === 'active' ? key : projectSelectionRef.current?.activeLookupKey
      }
      const isCurrent = () =>
        latest.current.client === client &&
        (paste
          ? projectAddRef.current === paste.request
          : projectSelectionRef.current === selection)
      if (!paste) {
        projectSelectionRef.current = selection
        failedPickRef.current = null
        setLoadingViews(true)
      }
      const setError = paste ? setGithubProjectPasteError : setGithubProjectError
      setError('')
      try {
        const views = await loadGitHubProjectViews(project)
        if (!isCurrent()) {
          return false
        }
        const selectedView = selectedProjectView(
          views,
          paste?.viewNumber,
          latest.current.settings.lastViewByProject[key]?.viewId
        )
        if (selectedView) {
          commitGitHubProjectView(project, selectedView.id, views)
          return true
        }
        // Resume only an interrupted board lookup, never a superseded pick or a dismissed chooser.
        const activeLookupKey = projectSelectionRef.current?.activeLookupKey
        projectSelectionRef.current = null
        setLoadingViews(false)
        setPendingGitHubProjectViewSelection((previous) => ({
          project,
          views,
          activeLookupKey: activeLookupKey ?? previous?.activeLookupKey
        }))
        setShowGitHubProjectViewPicker(true)
        return true
      } catch (err) {
        if (isCurrent()) {
          if (!paste) {
            failedPickRef.current = project
          }
          setError(
            (err instanceof Error && err.message) ||
              translate('tasks.projectBoard.selectProjectFailed', 'Failed to select project')
          )
        }
        return false
      } finally {
        if (!paste && selection === projectSelectionRef.current) {
          projectSelectionRef.current = null
          setLoadingViews(false)
        }
      }
    },
    [client, commitGitHubProjectView, loadGitHubProjectViews, taskStateHydrated, tasksSupported]
  )

  const retryGitHubProjectPick = useCallback(async (): Promise<void> => {
    if (failedPickRef.current) {
      await selectGitHubProject(failedPickRef.current)
    }
  }, [selectGitHubProject])

  const cancelGitHubProjectAdd = useCallback((closing = true) => {
    if (!closing) {
      return
    }
    projectAddRef.current = null
    setGithubProjectPasteBusy(false)
    setGithubProjectPasteError('')
  }, [])

  const resolveGitHubProjectFromInput = useCallback(async (): Promise<void> => {
    if (!client || connState !== 'connected' || !tasksSupported || !taskStateHydrated) {
      return
    }
    if (projectAddRef.current) {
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
    const add = Symbol()
    projectAddRef.current = add
    setGithubProjectPasteBusy(true)
    setGithubProjectPasteError('')
    try {
      const reply = await githubProjectRefResolve.request(client, {
        input,
        host: githubProjectHost(parsed.host)
      })
      const result = githubProjectRefResolve.interpret(reply)
      if (add !== projectAddRef.current) {
        return
      }
      if (!result.ok) {
        setGithubProjectPasteError(result.error.message || addProjectFailureMessage())
        return
      }
      const selected = await selectGitHubProject(
        {
          owner: result.owner,
          ownerType: result.ownerType,
          number: result.number,
          host: githubProjectHost(result.host ?? parsed.host)
        },
        { viewNumber: result.viewNumber, request: add }
      )
      if (selected && add === projectAddRef.current) {
        setGithubProjectPasteInput((current) =>
          current === githubProjectPasteInput ? '' : current
        )
        setShowGitHubProjectPicker(false)
      }
    } catch (err) {
      if (add !== projectAddRef.current) {
        return
      }
      triggerError()
      setGithubProjectPasteError(addProjectFailureMessage(err))
    } finally {
      if (add === projectAddRef.current) {
        projectAddRef.current = null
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
    githubProjectLoading: loadingTable !== null || loadingViews,
    /** The open view is loading again, so its table can stay up meanwhile. */
    githubProjectRefreshing: loadingTable === 'refresh' && !loadingViews,
    clearActiveGitHubProject,
    loadGitHubProjects,
    loadGitHubProjectViews,
    loadGitHubProjectTable,
    commitGitHubProjectView,
    selectGitHubProject,
    retryGitHubProjectPick,
    cancelGitHubProjectAdd,
    resolveGitHubProjectFromInput
  }
}
