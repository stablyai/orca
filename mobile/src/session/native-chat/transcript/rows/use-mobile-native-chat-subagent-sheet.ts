import { useCallback, useMemo } from 'react'
import {
  isSubagentBlock,
  isToolCallBlock,
  type NativeChatMessage,
  type NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  assignmentOf,
  promptOf
} from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-handoff'
import { codexCollabRowAgentIds } from '../../../../../../src/shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import {
  mobileNativeChatSubagentChain,
  mobileNativeChatSubagentSheetMessages
} from '../projection/mobile-native-chat-subagent-scope'
import type { MobileNativeChatController } from '../../mobile-native-chat-controller-contract'

const EMPTY_ROWS = new Map<string, readonly NativeChatMessage[]>()
const EMPTY_ENTRIES = new Map<string, NativeChatSubagentEntry>()

/** The run the subagent's newest revision names: its subagent block sits in its parent's rows, which may be a child's, so every list is scanned. */
function spawnRunOf(
  lists: readonly (readonly NativeChatMessage[])[],
  agentId: string
): string | undefined {
  let run: string | undefined
  for (const messages of lists) {
    for (const message of messages) {
      for (const block of message.blocks) {
        if (isSubagentBlock(block) && block.id === agentId && block.run !== undefined) {
          run = block.run
        }
      }
    }
  }
  return run
}

/** A resumed subagent's launch prompt: the first run's spawn call, found through the producer linkage its rows carry. */
function launchPromptOf(
  conversation: readonly NativeChatMessage[],
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>,
  agentId: string
): string | null {
  const first = (rows.get(agentId) ?? []).find(
    (row) =>
      row.producerKind !== 'background' &&
      (row.attempt ?? 1) === 1 &&
      row.providerParentRef !== undefined
  )
  const callId = first?.providerParentRef
  if (callId === undefined) {
    return null
  }
  const parent =
    first?.parentAgentId === undefined ? conversation : (rows.get(first.parentAgentId) ?? [])
  for (const message of parent) {
    for (const block of message.blocks) {
      if (isToolCallBlock(block) && block.callId === callId) {
        return promptOf(block.input)
      }
    }
  }
  return null
}

/** The spawn call's prompt, as desktop's handoff reads it: the call the run names, or Codex's `spawn_agent` naming the child, else the launch prompt. */
export function mobileNativeChatSubagentPrompt(
  agentId: string,
  conversation: readonly NativeChatMessage[],
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>
): string | null {
  const lists = [conversation, ...rows.values()]
  const run = spawnRunOf(lists, agentId)
  for (const messages of lists) {
    for (const message of messages) {
      for (const block of message.blocks) {
        if (!isToolCallBlock(block)) {
          continue
        }
        if (run !== undefined && block.callId === run) {
          return (
            assignmentOf(block.input) ??
            launchPromptOf(conversation, rows, agentId) ??
            promptOf(block.input)
          )
        }
        if (block.name === 'spawn_agent' && codexCollabRowAgentIds(block.input).includes(agentId)) {
          return promptOf(block.input)
        }
      }
    }
  }
  return launchPromptOf(conversation, rows, agentId)
}

export function useMobileNativeChatSubagentPrompt(
  agentId: string | null,
  conversation: readonly NativeChatMessage[] | undefined,
  rows: ReadonlyMap<string, readonly NativeChatMessage[]> | undefined
): string | null {
  return useMemo(
    () =>
      agentId !== null && conversation !== undefined
        ? mobileNativeChatSubagentPrompt(agentId, conversation, rows ?? EMPTY_ROWS)
        : null,
    [agentId, conversation, rows]
  )
}

/** Ids whose rows this chat holds — the only subagents a row may open. */
function mobileNativeChatSubagentAvailable(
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

/** The view prop the overlay hands down, named as the view names it; stable while the scope and
 *  the chat's background tasks hold, so the in-chat open context keeps its identity across frames. */
export function useMobileNativeChatSubagentViewProp(
  controller:
    | Pick<MobileNativeChatController, 'nativeChatSubagents' | 'nativeChatBackgroundTasks'>
    | undefined
) {
  const scope = controller?.nativeChatSubagents
  const backgroundTasks = controller?.nativeChatBackgroundTasks
  return useMemo(
    () =>
      scope
        ? {
            rows: scope.rows,
            entries: scope.entries,
            openId: scope.shownId,
            onOpen: scope.open ?? undefined,
            onClose: scope.close,
            backgroundTasks
          }
        : undefined,
    [scope, backgroundTasks]
  )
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
    [subagents?.onOpen, subagents?.rows]
  )
}

/** What the sheet draws for the open subagent: its name line, spawn chain, and rows with any ending row. */
export function useMobileNativeChatSubagentSheet(args: {
  openId: string | null
  rows?: ReadonlyMap<string, readonly NativeChatMessage[]>
  entries?: ReadonlyMap<string, NativeChatSubagentEntry>
  onOpen?: (agentId: string) => void
  onClose: () => void
}) {
  const rows = args.rows ?? EMPTY_ROWS
  const entries = args.entries ?? EMPTY_ENTRIES
  const agentId = args.openId != null && rows.has(args.openId) ? args.openId : null
  const entry = agentId ? entries.get(agentId) : undefined
  // Walks the sheet's own rows, so a parent it cannot open never appears in the chain.
  const chain = useMemo(
    () => (agentId ? mobileNativeChatSubagentChain(agentId, rows) : []),
    [agentId, rows]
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
  const own = agentId ? rows.get(agentId) : undefined
  const messages = useMemo(
    () => (agentId && own ? mobileNativeChatSubagentSheetMessages(agentId, own, entry) : []),
    [agentId, own, entry]
  )
  return {
    agentId,
    entry,
    messages,
    chain,
    available,
    onOpenSheetAgent
  }
}
