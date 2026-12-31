import { useCallback, useMemo, useState } from 'react'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { useBots } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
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

// Remember per-group workspace picker choices across panel switches within this app session.
const rememberedWorktreeByGroup = new Map<string, string>()

export function useBotGroupLinkedWorkspace(group: BotGroup | null): {
  resolution: BotGroupLinkedWorkspaceResolution
  selectWorktreeId: (worktreeId: string) => void
} {
  const groupKey = group ? botRefKey(group) : null
  const [selectedByGroup, setSelectedByGroup] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(rememberedWorktreeByGroup)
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
  const selectedWorktreeId = groupKey ? (selectedByGroup[groupKey] ?? null) : null
  const resolution = useMemo(
    () =>
      resolveBotGroupLinkedWorkspace({
        group,
        bots,
        ...catalog,
        selectedWorktreeId
      }),
    [group, bots, catalog, selectedWorktreeId]
  )
  const selectWorktreeId = useCallback(
    (worktreeId: string) => {
      if (!groupKey) {
        return
      }
      rememberedWorktreeByGroup.set(groupKey, worktreeId)
      setSelectedByGroup((previous) =>
        previous[groupKey] === worktreeId ? previous : { ...previous, [groupKey]: worktreeId }
      )
    },
    [groupKey]
  )
  return { resolution, selectWorktreeId }
}
