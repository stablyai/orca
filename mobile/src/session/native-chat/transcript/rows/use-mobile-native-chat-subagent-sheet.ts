import { useCallback, useMemo } from 'react'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  mobileNativeChatChildRowGroups,
  mobileNativeChatSubagentChain
} from '../projection/mobile-native-chat-subagent-scope'

const EMPTY_ROWS = new Map<string, readonly NativeChatMessage[]>()
const EMPTY_ENTRIES = new Map<string, NativeChatSubagentEntry>()

/** Ids whose rows this chat holds — the only subagents a row may open. */
export function mobileNativeChatSubagentAvailable(
  rows: ReadonlyMap<string, readonly NativeChatMessage[]> | undefined
): ReadonlySet<string> {
  return new Set(rows?.keys() ?? [])
}

/** The row tap target: open a child whose rows this chat holds, when the chat can open one. */
export function mobileNativeChatSubagentOpenValue(
  onOpen: ((agentId: string) => void) | undefined,
  rows: ReadonlyMap<string, readonly NativeChatMessage[]> | undefined
) {
  return onOpen ? { open: onOpen, available: mobileNativeChatSubagentAvailable(rows) } : null
}

/** The view prop the overlay hands down, named as the view names it. */
export function mobileNativeChatSubagentViewProp(scope: {
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  open: ((agentId: string) => void) | null
  shownId: string | null
  close: () => void
}) {
  return {
    rows: scope.rows,
    entries: scope.entries,
    openId: scope.shownId,
    onOpen: scope.open ?? undefined,
    onClose: scope.close
  }
}

export function useMobileNativeChatSubagentOpenValue(
  subagents:
    | {
        rows: ReadonlyMap<string, readonly NativeChatMessage[]>
        onOpen?: (agentId: string) => void
      }
    | undefined
) {
  return useMemo(
    () => mobileNativeChatSubagentOpenValue(subagents?.onOpen, subagents?.rows),
    [subagents]
  )
}

/** What the sheet draws for the open subagent: its name line, spawn chain, and rows. */
export function useMobileNativeChatSubagentSheet(args: {
  openId: string | null
  rows?: ReadonlyMap<string, readonly NativeChatMessage[]>
  entries?: ReadonlyMap<string, NativeChatSubagentEntry>
  allMessages: readonly NativeChatMessage[]
  onOpen?: (agentId: string) => void
  onClose: () => void
}) {
  const rows = args.rows ?? EMPTY_ROWS
  const entries = args.entries ?? EMPTY_ENTRIES
  const agentId = args.openId != null && rows.has(args.openId) ? args.openId : null
  const entry = agentId ? entries.get(agentId) : undefined
  const chain = useMemo(
    () =>
      agentId
        ? mobileNativeChatSubagentChain(agentId, mobileNativeChatChildRowGroups(args.allMessages))
        : [],
    [agentId, args.allMessages]
  )
  const { onOpen, onClose } = args
  const onOpenSheetAgent = useCallback(
    (next: string | null) => {
      if (next === null) {
        onClose()
      } else {
        onOpen?.(next)
      }
    },
    [onClose, onOpen]
  )
  const available = useMemo(() => new Set(rows.keys()), [rows])
  const openValue = useMemo(
    () => (args.onOpen ? { open: args.onOpen, available } : null),
    [args.onOpen, available]
  )
  return {
    agentId,
    entry,
    chain,
    available,
    openValue,
    onOpenSheetAgent
  }
}
