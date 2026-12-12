import { useCallback, useMemo, useState } from 'react'
import type {
  CustomBotGroupsConfig,
  CustomBotViewMode,
  GroupableBotEntryLike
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
  virtualEntries: TEntry[]
  dialogState: CustomGroupDialogState
  setViewMode: (mode: CustomBotViewMode) => void
  toggleSectionCollapsed: (sectionKey: string, groupId?: string) => void
  openNewDepartment: () => void
  openNewProject: () => void
  openGroupEditor: (focus?: { tab: 'departments' | 'projects'; groupId?: string }) => void
  closeDialog: () => void
  handleSaveDepartment: (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => Promise<void>
  handleSaveProject: (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => Promise<void>
} {
  const customGroups = useCustomBotGroups()
  const [dialogState, setDialogState] = useState<CustomGroupDialogState>(null)

  const botOnlyEntries = useMemo(() => entries.filter((entry) => entry.kind === 'bot'), [entries])
  const groupRoomEntries = useMemo(
    () => entries.filter((entry) => entry.kind === 'group'),
    [entries]
  )

  const hasDepartments = customGroups.config.departments.length > 0
  const hasProjects = customGroups.config.projects.some((project) => !project.archived)
  const hasRooms = groupRoomEntries.length > 0

  const effectiveViewMode: CustomBotViewMode =
    customGroups.viewMode === 'departments' && hasDepartments
      ? 'departments'
      : customGroups.viewMode === 'projects' && hasProjects
        ? 'projects'
        : customGroups.viewMode === 'rooms' && hasRooms
          ? 'rooms'
          : 'all'

  const groupedViewMode =
    (effectiveViewMode === 'departments' || effectiveViewMode === 'projects') && !searchOpen
      ? effectiveViewMode
      : null

  const virtualEntries: TEntry[] =
    effectiveViewMode === 'rooms' && !searchOpen ? groupRoomEntries : botOnlyEntries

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
      await customGroups.saveConfig(next)
      if (action === 'saved' && next.departments.length > 0) {
        customGroups.setViewMode('departments')
      } else if (next.departments.length === 0 && effectiveViewMode === 'departments') {
        customGroups.setViewMode('all')
      }
    },
    [customGroups, effectiveViewMode]
  )

  const handleSaveProject = useCallback(
    async (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => {
      await customGroups.saveConfig(next)
      const activeProjects = next.projects.filter((project) => !project.archived).length
      if (action === 'saved' && activeProjects > 0) {
        customGroups.setViewMode('projects')
      } else if (activeProjects === 0 && effectiveViewMode === 'projects') {
        customGroups.setViewMode('all')
      }
    },
    [customGroups, effectiveViewMode]
  )

  return {
    config: customGroups.config,
    localCollapsedKeys: customGroups.localCollapsedKeys,
    effectiveViewMode,
    groupedViewMode,
    hasDepartments,
    hasProjects,
    hasRooms,
    virtualEntries,
    dialogState,
    setViewMode: customGroups.setViewMode,
    toggleSectionCollapsed: customGroups.toggleSectionCollapsed,
    openNewDepartment,
    openNewProject,
    openGroupEditor,
    closeDialog,
    handleSaveDepartment,
    handleSaveProject
  }
}
