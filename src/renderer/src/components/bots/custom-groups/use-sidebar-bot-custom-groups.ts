import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  buildGroupedBotSections,
  type CustomBotGroupsConfig,
  type CustomBotViewMode,
  type GroupableBotEntryLike
} from '../../../../../shared/bots/custom-bot-groups'
import { useCustomBotGroups } from './use-custom-bot-groups'

export type CustomGroupDialogState =
  | { kind: 'department'; departmentId?: string }
  | { kind: 'project'; projectId?: string }
  | null

export function useSidebarBotCustomGroups<TEntry extends GroupableBotEntryLike>(
  entries: readonly TEntry[],
  searchOpen: boolean
): {
  config: CustomBotGroupsConfig
  localCollapsedKeys: ReadonlySet<string>
  effectiveViewMode: CustomBotViewMode
  groupedViewMode: 'departments' | 'projects' | null
  hasDepartments: boolean
  hasProjects: boolean
  hasRooms: boolean
  hasCustomGroups: boolean
  virtualEntries: TEntry[]
  dialogState: CustomGroupDialogState
  setViewMode: (mode: CustomBotViewMode) => void
  toggleSectionCollapsed: (sectionKey: string, groupId?: string) => void
  ensureEntryVisible: (entryKey: string) => void
  openNewDepartment: () => void
  openNewProject: () => void
  openGroupEditor: (focus?: { tab: 'departments' | 'projects'; groupId?: string }) => void
  closeDialog: () => void
  handleSaveDepartment: (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => Promise<void>
  handleSaveProject: (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => Promise<void>
} {
  const {
    config,
    loaded,
    viewMode,
    localCollapsedKeys,
    setViewMode,
    saveConfig,
    toggleSectionCollapsed
  } = useCustomBotGroups()
  const [dialogState, setDialogState] = useState<CustomGroupDialogState>(null)

  const botOnlyEntries = useMemo(() => entries.filter((entry) => entry.kind === 'bot'), [entries])
  const groupRoomEntries = useMemo(
    () => entries.filter((entry) => entry.kind === 'group'),
    [entries]
  )

  const hasDepartments = config.departments.length > 0
  const hasProjects = config.projects.length > 0
  const hasRooms = groupRoomEntries.length > 0
  const hasCustomGroups = hasDepartments || hasProjects

  const effectiveViewMode: CustomBotViewMode =
    viewMode === 'departments' && hasDepartments
      ? 'departments'
      : viewMode === 'projects' && hasProjects
        ? 'projects'
        : viewMode === 'rooms' && hasRooms
          ? 'rooms'
          : 'all'

  const previousAvailabilityRef = useRef({
    departments: hasDepartments,
    projects: hasProjects,
    rooms: hasRooms
  })

  useEffect(() => {
    const prev = previousAvailabilityRef.current
    const becameEmpty =
      (viewMode === 'departments' && !hasDepartments && (prev.departments || loaded)) ||
      (viewMode === 'projects' && !hasProjects && (prev.projects || loaded)) ||
      (viewMode === 'rooms' && !hasRooms && prev.rooms)
    previousAvailabilityRef.current = {
      departments: hasDepartments,
      projects: hasProjects,
      rooms: hasRooms
    }
    if (becameEmpty) {
      setViewMode('all')
    }
  }, [loaded, setViewMode, viewMode, hasDepartments, hasProjects, hasRooms])

  const groupedViewMode =
    (effectiveViewMode === 'departments' || effectiveViewMode === 'projects') && !searchOpen
      ? effectiveViewMode
      : null

  const virtualEntries: TEntry[] = searchOpen
    ? [...entries]
    : effectiveViewMode === 'rooms'
      ? groupRoomEntries
      : botOnlyEntries

  const ensureEntryVisible = useCallback(
    (entryKey: string) => {
      const target = entries.find((entry) => entry.id === entryKey)
      if (!target) {
        return
      }
      if (target.kind === 'group') {
        if (effectiveViewMode !== 'rooms') {
          setViewMode('rooms')
        }
        return
      }
      if (effectiveViewMode === 'rooms') {
        setViewMode('all')
        return
      }
      if (!groupedViewMode) {
        return
      }
      const sections = buildGroupedBotSections(entries, config, groupedViewMode, localCollapsedKeys)
      const matchingSections = sections.filter((section) =>
        section.entries.some((entry) => entry.id === entryKey)
      )
      if (matchingSections.length === 0) {
        setViewMode('all')
        return
      }
      if (matchingSections.every((section) => section.collapsed)) {
        const first = matchingSections[0]
        if (first) {
          toggleSectionCollapsed(first.key, first.groupId)
        }
      }
    },
    [
      config,
      localCollapsedKeys,
      setViewMode,
      toggleSectionCollapsed,
      effectiveViewMode,
      entries,
      groupedViewMode
    ]
  )

  const openNewDepartment = useCallback(() => setDialogState({ kind: 'department' }), [])
  const openNewProject = useCallback(() => setDialogState({ kind: 'project' }), [])
  const openGroupEditor = useCallback(
    (focus?: { tab: 'departments' | 'projects'; groupId?: string }) => {
      if (focus?.tab === 'projects') {
        setDialogState({ kind: 'project', projectId: focus.groupId })
      } else {
        setDialogState({ kind: 'department', departmentId: focus?.groupId })
      }
    },
    []
  )
  const closeDialog = useCallback(() => setDialogState(null), [])

  const handleSaveDepartment = useCallback(
    async (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => {
      await saveConfig(next)
      if (action === 'saved' && next.departments.length > 0) {
        setViewMode('departments')
      } else if (next.departments.length === 0 && effectiveViewMode === 'departments') {
        setViewMode('all')
      }
    },
    [saveConfig, setViewMode, effectiveViewMode]
  )

  const handleSaveProject = useCallback(
    async (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => {
      await saveConfig(next)
      if (action === 'saved' && next.projects.length > 0) {
        setViewMode('projects')
      } else if (next.projects.length === 0 && effectiveViewMode === 'projects') {
        setViewMode('all')
      }
    },
    [saveConfig, setViewMode, effectiveViewMode]
  )

  return {
    config,
    localCollapsedKeys,
    effectiveViewMode,
    groupedViewMode,
    hasDepartments,
    hasProjects,
    hasRooms,
    hasCustomGroups,
    virtualEntries,
    dialogState,
    setViewMode,
    toggleSectionCollapsed,
    ensureEntryVisible,
    openNewDepartment,
    openNewProject,
    openGroupEditor,
    closeDialog,
    handleSaveDepartment,
    handleSaveProject
  }
}

export function useEnsureCustomGroupEntryVisible(
  enabled: boolean,
  entryKey: string | null,
  ensureEntryVisible: (entryKey: string) => void
): void {
  useLayoutEffect(() => {
    if (enabled && entryKey) {
      ensureEntryVisible(entryKey)
    }
  }, [enabled, entryKey, ensureEntryVisible])
}
