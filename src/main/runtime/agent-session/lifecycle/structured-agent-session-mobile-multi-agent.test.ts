import { describe, expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAttentionEdge } from '#shared/agent-session/view/agent-session-attention'
import type { MobileNotificationDispatchEvent } from '#shared/notifications/mobile-notification-events'
import { getDefaultNotificationSettings } from '#shared/notifications/notification-settings-defaults'
import type {
  MultiAgentNotificationMode,
  MultiAgentNotificationModeOverride,
  NotificationSettings
} from '#shared/notifications/notification-settings-types'
import {
  createStructuredAttentionMobileDelivery,
  type BotGroupRoomOfSession
} from './structured-agent-session-mobile-attention'

const ALICE_SCOPE: AgentSessionExecutionLocation = {
  workspaceId: 'folder:home-alice',
  executionHostId: 'local',
  wslDistro: null,
  workspaceKind: 'folder'
}
const BOB_SCOPE: AgentSessionExecutionLocation = {
  workspaceId: 'folder:home-bob',
  executionHostId: 'local',
  wslDistro: null,
  workspaceKind: 'folder'
}
const SOLO_SCOPE: AgentSessionExecutionLocation = {
  workspaceId: 'folder:home-solo',
  executionHostId: 'local',
  wslDistro: null,
  workspaceKind: 'folder'
}

function makeSettings(mode: MultiAgentNotificationMode): NotificationSettings {
  return {
    ...getDefaultNotificationSettings(),
    multiAgentNotificationMode: mode
  }
}

function makeSummary(
  sessionId: string,
  overrides: Partial<AgentSessionStatusSummary> = {}
): AgentSessionStatusSummary {
  return {
    sessionId,
    workspaceId: 'folder:home-solo',
    agent: 'claude',
    status: 'idle',
    latestPrompt: '',
    updatedAt: 1_000,
    ...overrides
  }
}

function makeCompletionEdge(args: {
  sessionId: string
  turnId: string
  scope: AgentSessionExecutionLocation
  outcome?: 'success' | 'failure'
  lastAssistantMessage?: string
  quiet?: true
  withoutAssistantMessage?: true
}): AgentSessionAttentionEdge {
  return {
    type: 'completion',
    completion: {
      scope: args.scope,
      sessionId: args.sessionId,
      turnId: args.turnId,
      outcome: args.outcome ?? 'success',
      completedAt: 2_000,
      ...(args.lastAssistantMessage !== undefined
        ? { lastAssistantMessage: args.lastAssistantMessage }
        : {}),
      ...(args.quiet ? { quiet: true as const } : {}),
      ...(args.withoutAssistantMessage ? { withoutAssistantMessage: true as const } : {})
    }
  }
}

describe('structured-agent-session mobile multi-agent notification gating', () => {
  it('does not suppress solo completions for non-blocking background commands or failed turns with live subagents', () => {
    const dispatched: MobileNotificationDispatchEvent[] = []
    const delivery = createStructuredAttentionMobileDelivery({
      readNotificationSettings: () => makeSettings('final-completion'),
      readWorkspaceLabels: () => ({ worktreeLabel: 'Solo' }),
      isMuted: () => false,
      readOrchestration: () => undefined,
      dispatch: (event) => dispatched.push(event),
      reconcile: () => {},
      now: () => 5_000
    })

    // 1. User-started solo turn finishes while a background dev-server command is live -> MUST push immediately.
    delivery.deliver(
      makeCompletionEdge({
        sessionId: 'solo-1',
        turnId: 'turn-devserver',
        scope: SOLO_SCOPE,
        lastAssistantMessage: 'Started dev server on :3000.'
      }),
      makeSummary('solo-1', {
        backgroundTasks: [{ id: 'cmd-1', kind: 'command', state: 'monitoring' }],
        children: [
          {
            id: 'child-cmd-1',
            kind: 'command',
            state: 'monitoring',
            membership: 'live',
            firstObservedAt: 1,
            observedAt: 2,
            stoppable: true,
            invocation: { invocationId: 'inv-1', generation: 1 }
          }
        ]
      })
    )
    expect(dispatched).toHaveLength(1)

    // 2. Failed solo turn while a live subagent is still running -> MUST push immediately (never dropped).
    delivery.deliver(
      makeCompletionEdge({
        sessionId: 'solo-1',
        turnId: 'turn-failed',
        scope: SOLO_SCOPE,
        outcome: 'failure',
        lastAssistantMessage: 'Provider error'
      }),
      makeSummary('solo-1', {
        backgroundTasks: [{ id: 'sub-1', kind: 'agent', state: 'working' }]
      })
    )
    expect(dispatched).toHaveLength(2)
  })

  it('preserves replying bot override when group notificationMode inherits', () => {
    const run = (
      globalMode: MultiAgentNotificationMode,
      botMode: MultiAgentNotificationModeOverride | undefined,
      groupMode: BotGroupRoomOfSession['group']['notificationMode']
    ) => {
      const dispatched: MobileNotificationDispatchEvent[] = []
      const delivery = createStructuredAttentionMobileDelivery({
        readNotificationSettings: () => makeSettings(globalMode),
        readWorkspaceLabels: () => ({ worktreeLabel: 'Crew' }),
        isMuted: () => false,
        readOrchestration: () => undefined,
        readBotGroupRoom: () => ({
          group: {
            id: 'group-1',
            folderWorkspaceId: 'home-group-1',
            ...(groupMode ? { notificationMode: groupMode } : {})
          },
          threadId: undefined
        }),
        readBotNotificationMode: () => botMode,
        hasActiveMultiAgentWork: () => true,
        dispatch: (event) => dispatched.push(event),
        reconcile: () => {},
        now: () => 5_000
      })
      delivery.deliver(
        makeCompletionEdge({
          sessionId: 'bot-group-member-alice',
          turnId: 'turn-1',
          scope: ALICE_SCOPE,
          lastAssistantMessage: 'Intermediate reply'
        }),
        makeSummary('bot-group-member-alice')
      )
      return dispatched.length
    }

    // global=progress, bot=final-completion, group=inherit -> suppressed by bot override.
    expect(run('progress', 'final-completion', 'inherit')).toBe(0)
    // global=final-completion, bot=progress, group=inherit -> allowed by bot override.
    expect(run('final-completion', 'progress', 'inherit')).toBe(1)
    // explicit group override still wins over bot override.
    expect(run('progress', 'final-completion', 'progress')).toBe(1)
    expect(run('progress', 'progress', 'final-completion')).toBe(0)
  })

  it('defers group mobile completion when a sibling is active, flushes once on host-marked quiet completion, and deduplicates same-cycle siblings', () => {
    const dispatched: MobileNotificationDispatchEvent[] = []
    let activeWork = true
    const groupRoom: BotGroupRoomOfSession = {
      group: { id: 'group-1', folderWorkspaceId: 'home-group-1' },
      threadId: undefined
    }
    const delivery = createStructuredAttentionMobileDelivery({
      readNotificationSettings: () => makeSettings('final-completion'),
      readWorkspaceLabels: () => ({ worktreeLabel: 'Crew' }),
      isMuted: () => false,
      readOrchestration: () => undefined,
      readBotGroupRoom: () => groupRoom,
      hasActiveMultiAgentWork: () => activeWork,
      dispatch: (event) => dispatched.push(event),
      reconcile: () => {},
      now: () => 5_000
    })

    // 1. Alice finishes while Bob is working -> deferred, not discarded.
    delivery.deliver(
      makeCompletionEdge({
        sessionId: 'bot-group-member-alice',
        turnId: 'turn-alice-1',
        scope: ALICE_SCOPE,
        lastAssistantMessage: 'Finished the migration.'
      }),
      makeSummary('bot-group-member-alice')
    )
    expect(dispatched).toHaveLength(0)

    // 2. Bob finishes quietly (`quiet: true, withoutAssistantMessage: true`) -> flushes Alice's deferred push ONCE.
    activeWork = false
    delivery.deliver(
      makeCompletionEdge({
        sessionId: 'bot-group-member-bob',
        turnId: 'turn-bob-1',
        scope: BOB_SCOPE,
        quiet: true,
        withoutAssistantMessage: true
      }),
      makeSummary('bot-group-member-bob')
    )
    expect(dispatched).toHaveLength(1)
    expect(dispatched[0].body).toContain('Finished the migration.')

    // 3. Another sibling completion arriving in the same settled cycle does NOT send a second push.
    delivery.deliver(
      makeCompletionEdge({
        sessionId: 'bot-group-member-bob',
        turnId: 'turn-bob-2',
        scope: BOB_SCOPE,
        lastAssistantMessage: 'Late same-cycle echo'
      }),
      makeSummary('bot-group-member-bob')
    )
    expect(dispatched).toHaveLength(1)

    // 4. Observing a new working turn starts a new cycle, which notifies once when settled.
    delivery.observeStatus(
      makeSummary('bot-group-member-alice', { status: 'working' }),
      ALICE_SCOPE,
      { replay: false }
    )
    delivery.deliver(
      makeCompletionEdge({
        sessionId: 'bot-group-member-alice',
        turnId: 'turn-alice-new',
        scope: ALICE_SCOPE,
        lastAssistantMessage: 'New discussion complete.'
      }),
      makeSummary('bot-group-member-alice')
    )
    expect(dispatched).toHaveLength(2)
  })
})
