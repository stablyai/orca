import { useCallback, useMemo, useState } from 'react'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { readBots, readBotsEnabled, useBots } from '@/lib/bot-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { findBotGroupByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  resolveBotGroupLinkedWorkspace,
  type BotGroupLinkedWorkspaceResolution
} from './bot-group-project-workspace'

const LINKED_WORKSPACE_KEYS = [
  'projects',
  'projectHostSetups',
  'repos',
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'folderWorkspaces'
] as const

const EMPTY_CATALOG = {
  projects: [],
  projectHostSetups: [],
  repos: [],
  worktreeBuckets: {},
  detectedWorktreeBuckets: {},
  folders: []
}

// Remember per-group host-qualified workspace choices across panel switches within this app session.
const rememberedWorkspaceKeyByGroup = new Map<string, string>()

/** Lazily resolves the linked workspace id currently selected for a bot group without render subscriptions. */
export function resolveActiveBotGroupFilesWorktreeId(group: BotGroup | null): string | null {
  if (!group) {
    return null
  }
  const state = useAppStore.getState()
  const resolution = resolveBotGroupLinkedWorkspace({
    group,
    bots: readBots(),
    projects: state.projects,
    projectHostSetups: state.projectHostSetups,
    repos: state.repos,
    worktreeBuckets: selectWorktreesByRepo(state),
    detectedWorktreeBuckets: selectDetectedWorktreesByRepo(state),
    folders: selectFolderWorkspaces(state),
    selectedWorkspaceKey: rememberedWorkspaceKeyByGroup.get(botRefKey(group)) ?? null
  })
  return resolution.status === 'resolved' ? resolution.selected.worktreeId : null
}

/** Resolves the workspace targeted by global Files/Search shortcuts on the active page. */
export function resolveActivePageFilesWorktreeId(): string | null {
  const state = useAppStore.getState()
  const activeWorktreeId = state.activeWorktreeId
  if (!activeWorktreeId || !readBotsEnabled()) {
    return activeWorktreeId
  }
  const activeHostId = state.activeWorkspaceExecutionHostId ?? undefined
  const group = findBotGroupByWorkspace(readBotGroups(), activeWorktreeId, activeHostId)
  if (!group) {
    return activeWorktreeId
  }
  return resolveActiveBotGroupFilesWorktreeId(group) ?? activeWorktreeId
}

export function useBotGroupLinkedWorkspace(group: BotGroup | null): {
  resolution: BotGroupLinkedWorkspaceResolution
  selectWorkspaceKey: (workspaceKey: string) => void
} {
  const groupKey = group ? botRefKey(group) : null
  const [selectedByGroup, setSelectedByGroup] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(rememberedWorkspaceKeyByGroup)
  )
  const bots = useBots(group !== null, 'roster')
  const catalog = useAppStoreFieldsWhen(
    group !== null,
    LINKED_WORKSPACE_KEYS,
    useShallow((state) => ({
      projects: state.projects,
      projectHostSetups: state.projectHostSetups,
      repos: state.repos,
      worktreeBuckets: selectWorktreesByRepo(state),
      detectedWorktreeBuckets: selectDetectedWorktreesByRepo(state),
      folders: selectFolderWorkspaces(state)
    })),
    EMPTY_CATALOG
  )
  const selectedWorkspaceKey = groupKey ? (selectedByGroup[groupKey] ?? null) : null
  const resolution = useMemo(
    () =>
      resolveBotGroupLinkedWorkspace({
        group,
        bots,
        ...catalog,
        selectedWorkspaceKey
      }),
    [group, bots, catalog, selectedWorkspaceKey]
  )
  const selectWorkspaceKey = useCallback(
    (workspaceKey: string) => {
      if (!groupKey) {
        return
      }
      rememberedWorkspaceKeyByGroup.set(groupKey, workspaceKey)
      setSelectedByGroup((previous) =>
        previous[groupKey] === workspaceKey ? previous : { ...previous, [groupKey]: workspaceKey }
      )
    },
    [groupKey]
  )
  return { resolution, selectWorkspaceKey }
}
