import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type {
  GitHubProjectOwnerType,
  GitHubProjectSettings,
  GitHubProjectViewSummary
} from '../../../../../shared/github/projects/project-types'
import {
  GITHUB_PROJECT_REF_INPUT_TOO_LARGE_ERROR,
  hasBoundedGitHubProjectRefInputText,
  isGitHubProjectRefInputTooLarge
} from '../../../../../shared/github/projects/project-ref-input'
import {
  githubProjectHost,
  githubProjectIdentityKey
} from '../../../../../shared/github/projects/project-identity'
import { filterGitHubProjectPickerProjects } from '../../../../../shared/github/projects/project-picker-filter'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { ProjectPickerBrowse } from './ProjectPickerBrowse'
import { ProjectViewPickStep } from './ProjectPickerPanels'
import { parseProjectInput } from './project-picker-input'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'
import {
  getProjectPickerBrowseHost,
  listProjectViewsForRuntime,
  resolveProjectRefForRuntime
} from './project-picker-runtime'
import type { ProjectPickerChoice, ResolvedProjectSelection } from './project-picker-selection'
import { useProjectPickerBrowse } from './useProjectPickerBrowse'
import { appStoreActions } from '@/store/actions'

type Props = {
  activeProject: {
    owner: string
    ownerType: GitHubProjectOwnerType
    number: number
    host?: string
    title?: string
  } | null
  onSelect: (selection: ResolvedProjectSelection) => void
  sourceTarget: RuntimeClientTarget
}

const EMPTY_PROJECT_SETTINGS: GitHubProjectSettings = {
  pinned: [],
  recent: [],
  lastViewByProject: {},
  activeProject: null
}

export default function ProjectPicker({
  activeProject,
  onSelect,
  sourceTarget
}: Props): React.JSX.Element {
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const projectSettings = useMemo(
    () => settings?.githubProjects ?? EMPTY_PROJECT_SETTINGS,
    [settings?.githubProjects]
  )
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [pasteInput, setPasteInput] = useState('')
  const [pasteError, setPasteError] = useState<string | null>(null)
  const [pasteBusy, setPasteBusy] = useState(false)
  const [viewPickFor, setViewPickFor] = useState<ResolvedProjectSelection | null>(null)
  const [viewList, setViewList] = useState<GitHubProjectViewSummary[]>([])
  const [viewLoading, setViewLoading] = useState(false)
  // Only the newest view list may be shown.
  const viewRequestRef = useRef(0)
  const pasteRequestRef = useRef(0)
  const committingRef = useRef(false)
  const sourceTargetKey = sourceTarget.kind === 'environment' ? sourceTarget.environmentId : null
  const browseHost = getProjectPickerBrowseHost(activeProject ?? projectSettings.activeProject)
  const browse = useProjectPickerBrowse(sourceTarget, browseHost)
  const { loadBrowse } = browse

  const cancelPendingPaste = useCallback(() => {
    pasteRequestRef.current += 1
    if (!committingRef.current) {
      setPasteBusy(false)
    }
  }, [])

  const resetPendingRequests = useCallback(() => {
    viewRequestRef.current += 1
    cancelPendingPaste()
    setViewPickFor(null)
  }, [cancelPendingPaste])

  useEffect(() => {
    void sourceTargetKey
    return () => {
      resetPendingRequests()
      setPasteError(null)
    }
  }, [resetPendingRequests, sourceTargetKey])
  useEffect(() => {
    if (open && !viewPickFor) {
      void loadBrowse()
    }
  }, [loadBrowse, open, viewPickFor])

  const updateProjectSettings = useCallback(
    async (mutate: (previous: GitHubProjectSettings) => GitHubProjectSettings) => {
      await updateSettings({ githubProjects: mutate(projectSettings) })
    },
    [projectSettings, updateSettings]
  )

  const commitSelection = useCallback(
    async (selection: ResolvedProjectSelection) => {
      if (committingRef.current) {
        return
      }
      committingRef.current = true
      const session = viewRequestRef.current
      try {
        await updateProjectSettings((previous) => withSelectedProjectSettings(previous, selection))
        if (!mountedRef.current) {
          return
        }
        onSelect(selection)
        if (session === viewRequestRef.current) {
          setOpen(false)
          setQuery('')
          setViewPickFor(null)
        }
      } finally {
        committingRef.current = false
        if (mountedRef.current) {
          setPasteBusy(false)
        }
      }
    },
    [mountedRef, onSelect, updateProjectSettings]
  )

  const handleChooseProject = useCallback(
    async (choice: ProjectPickerChoice) => {
      if (committingRef.current) {
        return
      }
      const key = githubProjectIdentityKey(choice)
      const lastView = projectSettings.lastViewByProject[key]?.viewId
      if (lastView && choice.viewNumber === undefined) {
        await commitSelection(toSelection(choice, lastView))
        return
      }
      const selection = toSelection(choice)
      const request = ++viewRequestRef.current
      setViewPickFor(selection)
      setViewList([])
      setViewLoading(true)
      try {
        const result = await listProjectViewsForRuntime(
          sourceTarget,
          {
            owner: choice.owner,
            ownerType: choice.ownerType,
            projectNumber: choice.number,
            host: githubProjectHost(choice.host)
          },
          { wake: true }
        )
        if (!mountedRef.current || request !== viewRequestRef.current) {
          return
        }
        if (!result.ok) {
          toast.error(
            projectViewErrorMessage(result.error, { host: githubProjectHost(choice.host) })
          )
          return
        }
        setViewList(result.views)
        const requestedView = result.views.find((view) => view.number === choice.viewNumber)
        if (requestedView) {
          await commitSelection({ ...selection, viewId: requestedView.id })
        }
      } catch (error) {
        if (mountedRef.current && request === viewRequestRef.current) {
          toast.error(
            translate(
              'auto.components.github.project.ProjectPicker.44b2c6326b',
              'Failed to load views: {{value0}}',
              { value0: readIpcErrorDetail(error) ?? errorMessage(error) }
            )
          )
        }
      } finally {
        if (mountedRef.current && request === viewRequestRef.current) {
          setViewLoading(false)
        }
      }
    },
    [commitSelection, mountedRef, projectSettings.lastViewByProject, sourceTarget]
  )

  const handlePaste = useCallback(async () => {
    if (committingRef.current) {
      return
    }
    const request = ++pasteRequestRef.current
    const validated = validatePasteInput(pasteInput)
    if (!validated.ok) {
      setPasteBusy(false)
      setPasteError(validated.error)
      return
    }
    const { input, parsed } = validated
    setPasteError(null)
    setPasteBusy(true)
    try {
      const result = await resolveProjectRefForRuntime(sourceTarget, input, parsed.host, {
        wake: true
      })
      if (!mountedRef.current || request !== pasteRequestRef.current) {
        return
      }
      if (!result.ok) {
        setPasteError(projectViewErrorMessage(result.error, { host: parsed.host }))
        return
      }
      setPasteInput('')
      await handleChooseProject({
        owner: result.owner,
        ownerType: result.ownerType,
        number: result.number,
        host: githubProjectHost(result.host ?? parsed.host),
        title: result.title,
        ...(result.viewNumber !== undefined ? { viewNumber: result.viewNumber } : {})
      })
    } catch (error) {
      if (mountedRef.current && request === pasteRequestRef.current) {
        setPasteError(readIpcErrorDetail(error) ?? errorMessage(error))
      }
    } finally {
      if (mountedRef.current && request === pasteRequestRef.current) {
        setPasteBusy(false)
      }
    }
  }, [handleChooseProject, mountedRef, pasteInput, sourceTarget])

  const filteredBrowse = useMemo(
    () =>
      filterGitHubProjectPickerProjects({
        projects: browse.browseProjects,
        pinned: projectSettings.pinned,
        recent: projectSettings.recent,
        query
      }),
    [browse.browseProjects, projectSettings.pinned, projectSettings.recent, query]
  )
  const buttonLabel = activeProject
    ? `${activeProject.owner} / ${activeProject.title ?? `#${activeProject.number}`}`
    : t('projectViews.picker.chooseProject', 'Choose a project')

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          resetPendingRequests()
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1 border-border/50 bg-transparent text-xs"
        >
          <span className="truncate">{buttonLabel}</span>
          <ChevronDown className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[360px] p-0" align="start">
        {viewPickFor ? (
          <ProjectViewPickStep
            loading={viewLoading}
            views={viewList}
            onPick={(view) => commitSelection({ ...viewPickFor, viewId: view.id })}
            onBack={resetPendingRequests}
          />
        ) : (
          <ProjectPickerBrowse
            {...browse}
            browseHost={browseHost}
            filteredBrowse={filteredBrowse}
            projectSettings={projectSettings}
            query={query}
            onQueryChange={setQuery}
            onChooseProject={(choice) => {
              cancelPendingPaste()
              return handleChooseProject(choice)
            }}
            onUpdateSettings={updateProjectSettings}
            pasteInput={pasteInput}
            pasteError={pasteError}
            pasteBusy={pasteBusy}
            canSubmitPasteInput={!pasteBusy && hasBoundedGitHubProjectRefInputText(pasteInput)}
            onPasteInputChange={(input, error) => {
              cancelPendingPaste()
              setPasteInput(input)
              setPasteError(error)
            }}
            onPaste={handlePaste}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}

function withSelectedProjectSettings(
  previous: GitHubProjectSettings,
  selection: ResolvedProjectSelection
): GitHubProjectSettings {
  const key = githubProjectIdentityKey({
    owner: selection.owner,
    ownerType: selection.ownerType,
    number: selection.projectNumber,
    host: selection.host
  })
  const recent = [
    {
      owner: selection.owner,
      ownerType: selection.ownerType,
      number: selection.projectNumber,
      host: githubProjectHost(selection.host),
      lastOpenedAt: new Date().toISOString()
    },
    ...previous.recent.filter((entry) => githubProjectIdentityKey(entry) !== key)
  ].slice(0, 10)
  return {
    ...previous,
    recent,
    lastViewByProject: selection.viewId
      ? { ...previous.lastViewByProject, [key]: { viewId: selection.viewId } }
      : previous.lastViewByProject,
    activeProject: {
      owner: selection.owner,
      ownerType: selection.ownerType,
      number: selection.projectNumber,
      host: githubProjectHost(selection.host)
    }
  }
}

function validatePasteInput(
  raw: string
):
  | { ok: true; input: string; parsed: NonNullable<ReturnType<typeof parseProjectInput>> }
  | { ok: false; error: string } {
  if (isGitHubProjectRefInputTooLarge(raw)) {
    return {
      ok: false,
      error: projectViewErrorMessage({
        type: 'validation_error',
        message: GITHUB_PROJECT_REF_INPUT_TOO_LARGE_ERROR,
        reason: 'input_too_large'
      })
    }
  }
  const input = raw.trim()
  const parsed = parseProjectInput(input)
  if (!parsed) {
    return {
      ok: false,
      error: translate(
        'projectViews.picker.pasteUnparseable',
        'Expected a project URL or owner/number'
      )
    }
  }
  return { ok: true, input, parsed }
}

function toSelection(choice: ProjectPickerChoice, viewId?: string): ResolvedProjectSelection {
  return {
    owner: choice.owner,
    ownerType: choice.ownerType,
    projectNumber: choice.number,
    host: githubProjectHost(choice.host),
    ...(viewId ? { viewId } : {})
  }
}
