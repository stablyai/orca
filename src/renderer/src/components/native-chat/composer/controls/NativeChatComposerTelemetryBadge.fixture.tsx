import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../../../../../../shared/agent-session/journal/agent-journal-turn-lifecycle'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatSessionTelemetryProvider } from '../../usage/native-chat-session-telemetry-context'
import { NativeChatComposerWorkspace } from './NativeChatComposerWorkspace'

function makeSyntheticTurn(
  turn: AgentJournalTurnLifecycle,
  sequence: number
): AgentJournalRenderItem {
  return {
    itemId: `turn:${turn.turnId}`,
    revision: 1,
    sequence,
    observedAt: turn.startedAt ?? 10_000,
    body: { kind: 'turn', ...turn }
  }
}

const COMPLETED_TURNS: AgentJournalRenderItem[] = [
  makeSyntheticTurn(
    {
      turnId: 'fixture-t1',
      state: 'completed',
      outcome: 'success',
      startedAt: 10_000,
      completedAt: 15_000,
      durationMs: 5_000,
      contextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 15_000,
          usage: {
            inputTokens: 1_200,
            cacheCreationInputTokens: 600,
            cacheReadInputTokens: 3_500,
            outputTokens: 600
          }
        }
      }
    },
    1
  ),
  makeSyntheticTurn(
    {
      turnId: 'fixture-t2',
      state: 'completed',
      outcome: 'success',
      startedAt: 20_000,
      completedAt: 25_000,
      durationMs: 5_000,
      contextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 25_000,
          usage: {
            inputTokens: 1_200,
            cacheCreationInputTokens: 400,
            cacheReadInputTokens: 4_000,
            outputTokens: 900
          }
        }
      }
    },
    2
  )
]

function makeStreamingTurns(now: number): AgentJournalRenderItem[] {
  return [
    ...COMPLETED_TURNS,
    makeSyntheticTurn(
      {
        turnId: 'fixture-t3',
        state: 'running',
        startedAt: now - 4_000,
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: now,
            usage: {
              inputTokens: 600,
              cacheCreationInputTokens: 200,
              cacheReadInputTokens: 5_000,
              outputTokens: 240
            }
          }
        }
      },
      3
    )
  ]
}

function buildWorkspaceStore() {
  const repo: Repo = {
    id: 'telemetry-preview-repo',
    path: '/workspace/demo-app',
    displayName: 'demo-app',
    badgeColor: '',
    addedAt: 1,
    kind: 'git',
    executionHostId: 'local'
  }
  const workspace: Worktree = {
    id: `${repo.id}::${repo.path}`,
    repoId: repo.id,
    hostId: 'local',
    instanceId: 'telemetry-preview-instance',
    path: repo.path,
    displayName: 'demo-app',
    branch: 'feat/session-telemetry',
    head: 'a1b2c3d4e5f6',
    isBare: false,
    isMainWorktree: true,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
  return {
    repos: [repo],
    worktreesByRepo: { [repo.id]: [workspace] },
    unifiedTabsByWorktree: {
      [workspace.id]: [
        {
          id: 'telemetry-preview-tab',
          entityId: 'telemetry-preview-session',
          contentType: 'agent-session' as const,
          agentSessionAgent: 'claude' as const,
          worktreeId: workspace.id,
          groupId: 'preview',
          executionHostId: 'local' as const,
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
  }
}

function setupSyntheticMachine(): void {
  useAppStore.setState((state) => ({
    settings: { ...getDefaultSettings('/home/demo'), ...state.settings, machineName: '' }
  }))
}

function ComposerShell({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="native-chat-appearance bg-background p-4" style={nativeChatAppearanceStyle({})}>
      <div className="rounded-xl border border-border bg-input/40 px-3 py-2.5 text-sm text-chat-foreground-faint">
        Ask anything about this workspace…
      </div>
      {children}
    </div>
  )
}

/** Baseline composer footer before per-session telemetry (right side empty). */
export const beforeFooter = defineFixture({
  width: 680,
  store: buildWorkspaceStore(),
  setup: setupSyntheticMachine,
  render: () => (
    <ComposerShell>
      <NativeChatComposerWorkspace terminalTabId="telemetry-preview-tab" />
    </ComposerShell>
  )
})

/** Active streaming session showing live status, measured TPS, and cumulative session spend. */
export const afterGenerating = defineFixture({
  width: 680,
  store: buildWorkspaceStore(),
  setup: setupSyntheticMachine,
  render: () => {
    const now = Date.now()
    return (
      <ComposerShell>
        <NativeChatSessionTelemetryProvider
          sessionId="fixture-session-live"
          journalItems={makeStreamingTurns(now)}
          turnId="fixture-t3"
          isWorking
          liveContextUsage={{
            used: {
              kind: 'estimate',
              capturedAt: now,
              usage: {
                inputTokens: 600,
                cacheCreationInputTokens: 200,
                cacheReadInputTokens: 5_000,
                outputTokens: 240
              }
            }
          }}
          contextUsage={{
            usedTokens: 42_000,
            windowTokens: 200_000,
            percentage: 21,
            estimated: true,
            categories: []
          }}
        >
          <NativeChatComposerWorkspace terminalTabId="telemetry-preview-tab" isWorking />
        </NativeChatSessionTelemetryProvider>
      </ComposerShell>
    )
  }
})

/** Idle session retaining cumulative usage and last-turn TPS, plus state variants below. */
export const afterStatesAndIdle = defineFixture({
  width: 680,
  store: buildWorkspaceStore(),
  setup: setupSyntheticMachine,
  render: () => (
    <div
      className="native-chat-appearance flex flex-col gap-3 bg-background p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <div className="rounded-xl border border-border bg-input/40 px-3 py-2.5 text-sm text-chat-foreground-faint">
        Idle session with restored history (exact output TPS + cumulative spend)
      </div>
      <NativeChatSessionTelemetryProvider
        sessionId="fixture-session-idle"
        journalItems={COMPLETED_TURNS}
        isWorking={false}
        contextUsage={{
          usedTokens: 42_000,
          windowTokens: 200_000,
          percentage: 21,
          estimated: true,
          categories: []
        }}
      >
        <NativeChatComposerWorkspace terminalTabId="telemetry-preview-tab" />
      </NativeChatSessionTelemetryProvider>

      <div className="rounded-xl border border-border bg-input/40 px-3 py-2.5 text-sm text-chat-foreground-faint">
        Waiting for user approval
      </div>
      <NativeChatSessionTelemetryProvider
        sessionId="fixture-session-waiting"
        journalItems={COMPLETED_TURNS}
        isWorking={false}
        awaitingInput
      >
        <NativeChatComposerWorkspace terminalTabId="telemetry-preview-tab" />
      </NativeChatSessionTelemetryProvider>

      <div className="rounded-xl border border-border bg-input/40 px-3 py-2.5 text-sm text-chat-foreground-faint">
        Failed turn without provider usage breakdown (no fabricated total)
      </div>
      <NativeChatSessionTelemetryProvider
        sessionId="fixture-session-failed"
        journalItems={[]}
        latestTurn={{ turnId: 'fixture-fail', state: 'completed', outcome: 'failure' }}
        isWorking={false}
      >
        <NativeChatComposerWorkspace terminalTabId="telemetry-preview-tab" />
      </NativeChatSessionTelemetryProvider>
    </div>
  )
})
