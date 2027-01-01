import { createContext, useMemo, useRef, type PointerEventHandler } from 'react'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import { botSidebarTreeBranches } from './bot-sidebar-tree-branches'
import { useBotSidebarAppearance } from './bot-sidebar-appearance'
import { botSidebarEntryKey } from './hosts/bot-sidebar-entry-keys'
import { useBotTreeAvatarReveal } from './use-bot-tree-avatar-reveal'
import type { useBotSidebarList } from './sidebar/use-bot-sidebar-list'
import type { useBotsActiveHome } from './sidebar/ordering/bots-keyboard-cycle-publication'

type SidebarList = ReturnType<typeof useBotSidebarList>
type TreeGeometry = ReturnType<typeof botSidebarTreeBranches>

export type BotSidebarTree = TreeGeometry &
  ReturnType<typeof useBotTreeAvatarReveal> & {
    activeEntryId: string | undefined
    factById: ReadonlyMap<string, SidebarList['facts'][number]>
  }

export const BotSidebarTreeContext = createContext<BotSidebarTree | null>(null)

export function useBotTreeFolderHeaderPress(
  enabled: boolean,
  onPointerDown: PointerEventHandler<HTMLElement> | undefined
) {
  const pressedHeader = useRef(false)
  const startPress: PointerEventHandler<HTMLElement> = (event) => {
    pressedHeader.current = true
    onPointerDown?.(event)
  }
  return {
    onPointerDownCapture: enabled
      ? () => {
          pressedHeader.current = false
        }
      : undefined,
    onPointerDown: enabled ? startPress : onPointerDown,
    allowsClick: (detail: number) => !enabled || detail <= 0 || pressedHeader.current
  }
}

export type BotSidebarTreeInputs = {
  list: Pick<SidebarList, 'rows' | 'grouped' | 'arranged' | 'facts' | 'pinned'>
  activeGroupId: string | null | undefined
  botWorkspaceId: string | null
  isActiveHome: ReturnType<typeof useBotsActiveHome>['isActiveHome']
}

function findActiveEntryId(inputs: BotSidebarTreeInputs): string | undefined {
  const { list, isActiveHome, activeGroupId, botWorkspaceId } = inputs
  const activeEntry = list.arranged.find((entry) =>
    entry.kind === 'bot' ? isActiveHome(entry.bot, entry.home.id) : activeGroupId === entry.group.id
  )
  if (activeEntry || !botWorkspaceId || !list.grouped) {
    return activeEntry?.id
  }
  const target = readSidebarRevealTarget()
  return target.section === 'bots' && list.arranged.some(({ id }) => id === target.entryKey)
    ? target.entryKey
    : undefined
}

export function useBotSidebarTree(
  inputs: BotSidebarTreeInputs | undefined,
  previewId: string | undefined,
  getList: () => HTMLDivElement | null
): BotSidebarTree | null {
  const appearance = useBotSidebarAppearance()
  const treeList = appearance === 'tree' ? inputs?.list : undefined
  const treeEnabled = treeList !== undefined
  const activeEntryId = treeEnabled && inputs ? (previewId ?? findActiveEntryId(inputs)) : undefined
  const rows = treeList?.rows
  const parents = treeList?.grouped?.byKey
  const pinned = treeList?.pinned?.own
  const facts = treeList?.facts
  const displayedParents = useMemo(() => {
    if (!pinned?.size || !parents) {
      return parents
    }
    const displayed = new Map(parents)
    for (const id of pinned) {
      displayed.delete(id)
    }
    return displayed
  }, [parents, pinned])
  const geometry = useMemo(
    () => (rows ? botSidebarTreeBranches(rows, displayedParents, activeEntryId) : null),
    [rows, displayedParents, activeEntryId]
  )
  const factById = useMemo(
    () => new Map(facts?.map((fact) => [botSidebarEntryKey(fact.bot), fact])),
    [facts]
  )
  const reveal = useBotTreeAvatarReveal(treeList, displayedParents, getList)
  if (!geometry || !facts) {
    return null
  }
  return { ...geometry, ...reveal, activeEntryId, factById }
}
