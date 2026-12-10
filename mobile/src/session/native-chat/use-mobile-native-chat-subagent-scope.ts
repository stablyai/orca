import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../src/shared/native-chat/native-chat-types'
import {
  mobileNativeChatMessageAgentId,
  mobileNativeChatSubagentEntries
} from './transcript/projection/mobile-native-chat-subagent-scope'

const EMPTY_ROWS: ReadonlyMap<string, readonly NativeChatMessage[]> = new Map()

/** The scope hook's inputs from the controller's own args. */
export type MobileNativeChatSubagentLink = {
  pendingSubagentId: string | null
  subagentOpened: (agentId: string) => void
}

export function mobileNativeChatSubagentScopeInput(
  link: MobileNativeChatSubagentLink | undefined,
  structured: boolean,
  structuredRows: ReadonlyMap<string, readonly NativeChatMessage[]> | undefined,
  conversation: readonly NativeChatMessage[]
) {
  return { structured, link, structuredRows, conversation }
}

/** The scope for one chat, built where the structured session and route request meet. */
export function useMobileNativeChatSubagentScopeFor(args: {
  structured: boolean
  link: { pendingSubagentId: string | null; subagentOpened: (agentId: string) => void } | undefined
  structuredRows: ReadonlyMap<string, readonly NativeChatMessage[]> | undefined
  conversation: readonly NativeChatMessage[]
}): MobileNativeChatSubagentScope {
  const { structured, link, structuredRows, conversation } = args
  return useMobileNativeChatSubagentScope({
    structured,
    rows: structured ? structuredRows : undefined,
    pendingSubagentId: link?.pendingSubagentId,
    onSubagentOpened: link?.subagentOpened,
    conversation
  })
}

export type MobileNativeChatSubagentScopeArgs = {
  structured: boolean
  rows: ReadonlyMap<string, readonly NativeChatMessage[]> | undefined
  pendingSubagentId?: string | null
  onSubagentOpened?: (agentId: string) => void
  conversation: readonly NativeChatMessage[]
}

export type MobileNativeChatSubagentScope = {
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>
  open: ((agentId: string) => void) | null
  shownId: string | null
  close: () => void
}

/** The open-subagent sheet's state: which child is shown, once its rows have loaded. */
export function useMobileNativeChatSubagentScope(
  args: MobileNativeChatSubagentScopeArgs
): MobileNativeChatSubagentScope {
  const rows = args.structured ? (args.rows ?? EMPTY_ROWS) : EMPTY_ROWS
  const [openId, setOpenId] = useState<string | null>(null)
  const open = useCallback(
    (agentId: string) => {
      if (rows.has(agentId)) {
        setOpenId(agentId)
      }
    },
    [rows]
  )
  const close = useCallback(() => setOpenId(null), [])
  const shownId = openId !== null && rows.has(openId) ? openId : null
  const pendingId =
    shownId === null && args.pendingSubagentId != null && rows.has(args.pendingSubagentId)
      ? args.pendingSubagentId
      : null
  const announced = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (pendingId !== null && announced.current !== pendingId) {
      announced.current = pendingId
      args.onSubagentOpened?.(pendingId)
    }
  }, [args.onSubagentOpened, pendingId])
  const entries = useMobileNativeChatSubagentEntries(args.conversation, rows)
  return {
    entries,
    rows,
    open: args.structured ? open : null,
    close,
    shownId: shownId ?? pendingId
  }
}

function useMobileNativeChatSubagentEntries(
  conversation: readonly NativeChatMessage[],
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>
): ReadonlyMap<string, NativeChatSubagentEntry> {
  return useMemo(
    () =>
      mobileNativeChatSubagentEntries(
        conversation.filter((message) => mobileNativeChatMessageAgentId(message) === null),
        rows
      ),
    [conversation, rows]
  )
}
