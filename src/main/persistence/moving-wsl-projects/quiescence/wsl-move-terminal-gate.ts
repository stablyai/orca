// Never end work automatically; missing daemon evidence blocks rather than guessing a pane is restorable.
import type { AgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import {
  MAX_ORCAD_MIGRATION_SCROLLBACK_SNAPSHOTS,
  MAX_ORCAD_MIGRATION_SCROLLBACK_TOTAL_BYTES
} from '#shared/orcad-migration/orcad-migration-scrollback'
import type { WslMoveBlockingChat } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMoveUnverifiableReason } from '#shared/wsl-move/wsl-move-unverifiable-reason'
import { TERMINAL_SCROLLBACK_STORE_BYTE_LIMIT } from '#shared/terminal/replay/terminal-scrollback-limits'
import { isNonNegativeSafeInteger } from '#shared/validation/non-negative-safe-integer'

export type WslMovePaneFacts = {
  paneKey: string
  /** Same foreground probe as close-tab warnings. */
  foreground: 'shell-idle' | 'process-running' | 'unverifiable'
  /** With an `unverifiable` foreground, or for what `process-running` was found to be. */
  cause?: WslMoveUnverifiableReason
  /** Only foreground ownership lets a current agent row vouch for the process. */
  agent?: { state: AgentStatusState; resumable: boolean; ownsForeground: boolean }
  scrollbackBytes: number
}

/** A native chat whose agent works or starts here, or cannot be read while it runs. */
export type WslMoveChatFacts = WslMoveBlockingChat & { state: 'working' | 'unverifiable' }

export type WslMoveGateInputs = {
  panes: readonly WslMovePaneFacts[]
  chats: readonly WslMoveChatFacts[]
  runningAutomationRunIds: readonly string[]
  activeDispatchIds: readonly string[]
}

export type WslMoveGateAction = 'wait' | 'end' | 'skip-project' | 'clear-scrollback'

export type WslMoveGateBlocker = {
  kind:
    | 'agent-working'
    | 'process-running'
    | 'agent-not-resumable'
    | 'unverifiable'
    | 'automation-running'
    | 'dispatch-running'
    | 'scrollback-too-large'
  ids: string[]
  actions: WslMoveGateAction[]
  chats?: WslMoveBlockingChat[]
  waitingIds?: string[]
  causes?: Record<string, WslMoveUnverifiableReason>
}

export type WslMoveGateVerdict =
  | { verdict: 'ready'; paneKeys: string[] }
  | { verdict: 'blocked'; blockers: WslMoveGateBlocker[] }

// Waiting and blocked both include agents awaiting human input.
const AGENT_BUSY_STATES: ReadonlySet<AgentStatusState> = new Set(['working', 'waiting', 'blocked'])

export function assessWslMoveTerminals(inputs: WslMoveGateInputs): WslMoveGateVerdict {
  const blockers = new Map<WslMoveGateBlocker['kind'], WslMoveGateBlocker>()
  const block = (kind: WslMoveGateBlocker['kind'], id: string, actions: WslMoveGateAction[]) => {
    const existing = blockers.get(kind)
    if (!existing) {
      blockers.set(kind, { kind, ids: [id], actions })
    } else if (!existing.ids.includes(id)) {
      existing.ids.push(id)
    }
  }
  for (const pane of inputs.panes) {
    // Retained agent rows cannot vouch for another foreground process.
    const agent = pane.agent?.ownsForeground ? pane.agent : undefined
    const hasByteCount = isNonNegativeSafeInteger(pane.scrollbackBytes)
    if (pane.foreground === 'unverifiable' || !hasByteCount) {
      block('unverifiable', pane.paneKey, ['wait', 'skip-project'])
      const blocker = blockers.get('unverifiable')
      const cause = pane.foreground === 'unverifiable' ? pane.cause : 'output_size'
      if (blocker && cause) {
        blocker.causes = { ...blocker.causes, [pane.paneKey]: cause }
      }
    } else if (agent && AGENT_BUSY_STATES.has(agent.state)) {
      block('agent-working', pane.paneKey, ['wait', 'end', 'skip-project'])
      const blocker = blockers.get('agent-working')
      if (blocker && agent.state !== 'working') {
        blocker.waitingIds = [...new Set([...(blocker.waitingIds ?? []), pane.paneKey])]
      }
    } else if (agent && !agent.resumable) {
      block('agent-not-resumable', pane.paneKey, ['end', 'skip-project'])
    } else if (pane.foreground === 'process-running' && !agent) {
      block('process-running', pane.paneKey, ['end', 'skip-project'])
      const blocker = blockers.get('process-running')
      if (blocker && pane.cause) {
        blocker.causes = { ...blocker.causes, [pane.paneKey]: pane.cause }
      }
    }
    if (hasByteCount && pane.scrollbackBytes > TERMINAL_SCROLLBACK_STORE_BYTE_LIMIT) {
      block('scrollback-too-large', pane.paneKey, ['clear-scrollback'])
    }
  }
  for (const id of inputs.runningAutomationRunIds) {
    block('automation-running', id, ['wait', 'skip-project'])
  }
  for (const id of inputs.activeDispatchIds) {
    block('dispatch-running', id, ['wait', 'skip-project'])
  }
  // Duplicate panes contribute their maximum size once.
  const scrollbackByPane = new Map<string, number>()
  for (const pane of inputs.panes) {
    if (isNonNegativeSafeInteger(pane.scrollbackBytes) && pane.scrollbackBytes > 0) {
      const bytes = Math.max(scrollbackByPane.get(pane.paneKey) ?? 0, pane.scrollbackBytes)
      scrollbackByPane.set(pane.paneKey, bytes)
    }
  }
  // Report all cap violations together so clearing one pane cannot reveal another hidden blocker.
  const total = [...scrollbackByPane.values()].reduce((sum, bytes) => sum + bytes, 0)
  if (
    total > MAX_ORCAD_MIGRATION_SCROLLBACK_TOTAL_BYTES ||
    scrollbackByPane.size > MAX_ORCAD_MIGRATION_SCROLLBACK_SNAPSHOTS
  ) {
    for (const paneKey of scrollbackByPane.keys()) {
      block('scrollback-too-large', paneKey, ['clear-scrollback'])
    }
  }
  const blocked = [...blockers.values(), ...wslMoveChatBlockers(inputs.chats)]
  return blocked.length > 0
    ? { verdict: 'blocked', blockers: blocked }
    : { verdict: 'ready', paneKeys: [...new Set(inputs.panes.map((pane) => pane.paneKey))] }
}

export function wslMoveChatBlockers(chats: readonly WslMoveChatFacts[]): WslMoveGateBlocker[] {
  return (['working', 'unverifiable'] as const).flatMap((state) => {
    const held = chats.filter((chat) => chat.state === state)
    return held.length === 0
      ? []
      : {
          kind: state === 'working' ? 'agent-working' : 'unverifiable',
          ids: held.map((chat) => chat.sessionId),
          actions: state === 'working' ? ['wait', 'end', 'skip-project'] : ['wait', 'skip-project'],
          chats: held.map(({ sessionId, workspaceId, title }) => ({
            sessionId,
            workspaceId,
            title
          })),
          ...(state === 'unverifiable'
            ? {
                causes: Object.fromEntries(
                  held.map(({ sessionId }) => [sessionId, 'chats_unread' as const])
                )
              }
            : {})
        }
  })
}
