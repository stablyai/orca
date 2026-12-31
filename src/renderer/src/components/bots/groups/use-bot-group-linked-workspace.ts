import { useCallback, useMemo, useState } from 'react'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { readBots, useBots } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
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
