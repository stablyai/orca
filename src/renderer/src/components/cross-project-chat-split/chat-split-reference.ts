import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { z } from 'zod'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import type { StructuredAgentSessionTab } from '../native-chat/pane/routing/native-chat-surface-slots'

export type ChatSplitReference = {
  worktreeId: string
  tabId: string
  sessionId: string
  executionHostId: ExecutionHostId
}
export type ChatSplitSnapshot = {
  version: 2
  enabled: boolean
  focusedPane: string
  panes: { id: string; reference: ChatSplitReference | null }[]
  layout: TabGroupLayoutNode
  catalogOpen?: boolean
  maximizedPane?: string | null
}
export type ChatSplitTabState = WorktreeRuntimeOwnerState & {
  unifiedTabsByWorktree: Record<string, readonly Tab[]>
  groupsByWorktree: Record<string, readonly TabGroup[]>
  tabsByWorktree?: Record<string, readonly { id: string }[]>
}

export function sameChatSplitReference(
  left: ChatSplitReference | null | undefined,
  right: ChatSplitReference
): boolean {
  return Boolean(
    left &&
    left.executionHostId === right.executionHostId &&
    left.worktreeId === right.worktreeId &&
    left.tabId === right.tabId &&
    left.sessionId === right.sessionId
  )
}

type ChatSplitTab = StructuredAgentSessionTab | (Tab & { contentType: 'terminal' })

export const chatSplitReferenceSchema = z.object({
  worktreeId: z.string().min(1),
  tabId: z.string().min(1),
  sessionId: z.string().min(1),
  executionHostId: z.string().transform((value, context) => {
    const parsed = parseExecutionHostId(value)
    if (parsed) {
      return parsed.id
    }
    context.addIssue({ code: 'custom' })
    return z.NEVER
  })
})

const ratioSchema = z
  .number()
  .finite()
  .transform((value) => Math.min(0.85, Math.max(0.15, value)))
const layoutSchema: z.ZodType<TabGroupLayoutNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('leaf'), groupId: z.string().min(1) }),
    z.object({
      type: z.literal('split'),
      direction: z.enum(['horizontal', 'vertical']),
      ratio: ratioSchema.optional(),
      first: layoutSchema,
      second: layoutSchema
    })
  ])
)

const snapshotSchema = z
  .object({
    version: z.literal(2),
    enabled: z.boolean(),
    focusedPane: z.string().min(1),
    panes: z
      .array(z.object({ id: z.string().min(1), reference: chatSplitReferenceSchema.nullable() }))
      .min(1),
    layout: layoutSchema,
    catalogOpen: z.boolean().optional(),
    maximizedPane: z.string().min(1).nullable().optional()
  })
  .refine(({ panes, layout, focusedPane, maximizedPane }) => {
    const ids = panes.map((pane) => pane.id)
    const owners = panes.flatMap(({ reference }) =>
      reference
        ? [
            JSON.stringify([
              reference.executionHostId,
              reference.worktreeId,
              reference.tabId,
              reference.sessionId
            ])
          ]
        : []
    )
    const leaves: string[] = []
    const visit = (node: TabGroupLayoutNode): void => {
      if (node.type === 'leaf') {
        leaves.push(node.groupId)
      } else {
        visit(node.first)
        visit(node.second)
      }
    }
    visit(layout)
    return (
      ids.includes(focusedPane) &&
      (!maximizedPane || ids.includes(maximizedPane)) &&
      new Set(ids).size === ids.length &&
      new Set(owners).size === owners.length &&
      leaves.length === ids.length &&
      new Set(leaves).size === ids.length &&
      leaves.every((id) => ids.includes(id))
    )
  })

const legacySnapshotSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  direction: z.enum(['horizontal', 'vertical']),
  ratio: ratioSchema,
  focusedPane: z.union([z.literal(0), z.literal(1)]),
  panes: z.tuple([chatSplitReferenceSchema.nullable(), chatSplitReferenceSchema.nullable()])
})

export function parseChatSplitState(raw: string | null): ChatSplitSnapshot | null {
  if (!raw) {
    return null
  }
  try {
    let value: unknown = JSON.parse(raw)
    const legacy = legacySnapshotSchema.safeParse(value)
    if (legacy.success) {
      const old = legacy.data
      value = {
        version: 2,
        enabled: old.enabled,
        focusedPane: `pane-${old.focusedPane}`,
        panes: old.panes.map((reference, index) => ({ id: `pane-${index}`, reference })),
        layout: {
          type: 'split',
          direction: old.direction,
          ratio: old.ratio,
          first: { type: 'leaf', groupId: 'pane-0' },
          second: { type: 'leaf', groupId: 'pane-1' }
        }
      }
    }
    const parsed = snapshotSchema.safeParse(value)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function resolveChatSplitTab(
  state: ChatSplitTabState,
  reference: ChatSplitReference
): ChatSplitTab | null {
  if (!structuredAgentSessionTargetForHost(reference.executionHostId)) {
    return null
  }
  const tab = state.unifiedTabsByWorktree[reference.worktreeId]?.find(
    (candidate): candidate is ChatSplitTab =>
      candidate.id === reference.tabId &&
      candidate.entityId === reference.sessionId &&
      candidate.worktreeId === reference.worktreeId &&
      ((isStructuredTab(candidate) && Boolean(candidate.agentSessionAgent)) ||
        (candidate.contentType === 'terminal' &&
          Boolean(
            state.tabsByWorktree?.[reference.worktreeId]?.some(
              (tab) => tab.id === candidate.entityId
            )
          ))) &&
      structuredAgentSessionOwnerForTab(state, candidate) === reference.executionHostId
  )
  return tab &&
    state.groupsByWorktree[reference.worktreeId]?.some(
      (group) => group.id === tab.groupId && group.tabOrder.includes(tab.id)
    )
    ? tab
    : null
}
