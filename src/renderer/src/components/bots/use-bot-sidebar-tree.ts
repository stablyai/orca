import { createContext, useLayoutEffect, useMemo, useRef, type PointerEventHandler } from 'react'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import { hasLayoutBox } from '@/lib/list-interaction/virtualized-hidden-row-measurement'
import { botSidebarTreeBranches } from './bot-sidebar-tree-branches'
import { useBotSidebarAppearance } from './bot-sidebar-appearance'
import { revealBotSidebarRow } from './reveal-bot-sidebar-row'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import type { useBotSidebarList } from './use-bot-sidebar-list'
import type { useBotsActiveHome } from './bots-keyboard-cycle-publication'

type SidebarList = ReturnType<typeof useBotSidebarList>
type TreeGeometry = ReturnType<typeof botSidebarTreeBranches>

export type BotSidebarTree = TreeGeometry & {
  activeEntryId: string | undefined
  factById: ReadonlyMap<string, SidebarList['facts'][number]>
  revealEntry: (id: string) => void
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
  list: Pick<SidebarList, 'rows' | 'grouped' | 'arranged' | 'facts'>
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
  const facts = treeList?.facts
  const geometry = useMemo(
    () => (rows ? botSidebarTreeBranches(rows, parents, activeEntryId) : null),
    [rows, parents, activeEntryId]
  )
  const factById = useMemo(
    () => new Map(facts?.map((fact) => [botSidebarEntryKey(fact.bot), fact])),
    [facts]
  )
  const pendingReveal = useRef<(() => void) | null>(null)
  useLayoutEffect(
    () => () => {
      pendingReveal.current?.()
      pendingReveal.current = null
    },
    [treeEnabled]
  )
  if (!geometry || !facts) {
    return null
  }
  return {
    ...geometry,
    activeEntryId,
    factById,
    revealEntry: (id) => {
      pendingReveal.current?.()
      const list = getList()
      if (!list) {
        return
      }
      const document = list.ownerDocument
      const focused = document.activeElement
      pendingReveal.current = revealBotSidebarRow({
        sidebarKey: id,
        isCurrent: () =>
          getList() === list &&
          hasLayoutBox(list) &&
          (document.activeElement === focused || document.activeElement === document.body),
        focusName: true,
        getList
      })
    }
  }
}
