import { useRef } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { NativeChatComposerTelemetryBadge } from './controls/NativeChatComposerTelemetryBadge'
import { NativeChatComposerWorkspace } from './controls/NativeChatComposerWorkspace'
import { NativeChatStructuredPromptCard } from '../prompts/NativeChatStructuredPromptCard'
import { workerDockFixturePane } from '../tools/tasks/dock/worker-dock-pane-fixture'
import {
  FindBar,
  RealComposer,
  Tray,
  goal,
  running
} from '../tools/tasks/dock/worker-dock-stack-fixture'
import { NativeChatUsageLimitDock } from '../usage/NativeChatUsageLimitDock'
import { NativeChatSessionTelemetryProvider } from '../usage/native-chat-session-telemetry-context'
import {
  UsageLimitFixtureProviders,
  usageLimitFixtureMessages,
  type UsageLimitFixtureState
} from '../usage/native-chat-usage-limit-fixture-state'

// Dev-only: everything drawn around the message box, every neighbour on, in main's order.
// Read composer/AGENTS.md before changing the composer or anything above or below it.
type Scene = {
  /** The worker island's list open instead of its folded pill. */
  open?: boolean
  /** A question card stands in for the composer, as a chat's does. */
  question?: boolean
  /** Only the composer and the usage-limit card: every other neighbour off. */
  bare?: boolean
  usage: UsageLimitFixtureState
  /** False: the chat continued, so no stop is current. */
  stopped?: boolean
  /** The chat's own approval, or its question folded to a strip, in place of the composer. */
  prompt?: 'approval' | 'folded'
  /** Chinese copy, whose times read in 24-hour form. */
  zh?: boolean | 'zh-Hant'
}

const limitHit: UsageLimitFixtureState = {
  agent: 'Codex',
  window: 'session',
  resetIn: 134,
  auto: 'off',
  handOff: 'ready',
  frame: true
}
const autoOn: UsageLimitFixtureState = { ...limitHit, auto: 'scheduled' }
const noReset: UsageLimitFixtureState = { agent: 'Codex', window: 'session', frame: true }
const noResetScheduled: UsageLimitFixtureState = {
  agent: 'Codex',
  window: 'session',
  auto: 'scheduled',
  autoIn: 45,
  frame: true
}
const back: UsageLimitFixtureState = { agent: 'Codex', window: 'session', resetIn: -1 }
const backScheduled: UsageLimitFixtureState = {
  agent: 'Codex',
  window: 'session',
  resetIn: -1,
  auto: 'scheduled',
  autoIn: 15,
  frame: true
}

const pending = {
  state: 'pending',
  selectedOptionId: null,
  resolvedAt: null,
  resolvedBy: null
} as const
const approval: StructuredPromptItem = {
  itemId: 'fixture-approval',
  revision: 0,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'approval',
    title: 'Run the release script',
    detail: 'pnpm release:notes --draft',
    options: [
      { id: 'allow', label: 'Allow' },
      { id: 'deny', label: 'Deny' }
    ],
    resolution: pending
  }
}
const question: StructuredPromptItem = {
  itemId: 'fixture-question',
  revision: 0,
  sequence: 2,
  observedAt: 1,
  body: {
    kind: 'question',
    question: 'Which change should the release notes lead with?',
    options: [
      { id: 'workers', label: 'Worker reliability' },
      { id: 'composer', label: 'Composer layout' }
    ],
    resolution: pending
  }
}

function PromptCard({ kind }: { kind: 'approval' | 'folded' }) {
  const input = useRef<HTMLTextAreaElement>(null)
  return (
    <NativeChatStructuredPromptCard
      prompt={kind === 'approval' ? approval : question}
      promptResponse={{ holds: () => false, respond: async () => null }}
      onCancel={() => {}}
      shouldFocus={false}
      answerInputRef={input}
    />
  )
}

// Escape folds the chat's question to its strip, as a reader does.
async function foldQuestion(frame: HTMLElement): Promise<void> {
  frame
    .querySelector('[data-native-chat-question-card]')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await showJumpToLatest(frame)
  // The strip takes focus by keyboard; drop it so no ring or tooltip covers the shot.
  const focused = document.activeElement
  if (focused instanceof HTMLElement) {
    focused.blur()
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
}

// Scrolls a little above the end, so Jump to latest shows while the transcript's last rows stay in view.
async function showJumpToLatest(frame: HTMLElement): Promise<void> {
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const transcript = frame.querySelector<HTMLElement>('[data-fixture-transcript]')
  if (transcript) {
    transcript.scrollTop = transcript.scrollHeight - transcript.clientHeight - 32
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
}

const SURROUNDINGS_TELEMETRY_TURNS: AgentJournalRenderItem[] = [
  {
    itemId: 'turn:surroundings-t1',
    revision: 1,
    sequence: 1,
    observedAt: 10_000,
    body: {
      kind: 'turn',
      turnId: 'surroundings-t1',
      state: 'completed',
      outcome: 'success',
      startedAt: 10_000,
      completedAt: 15_000,
      durationMs: 5_000,
      contextUsage: {
        turnSpend: {
          inputTokens: 1_800,
          cacheCreationInputTokens: 600,
          cacheReadInputTokens: 7_400,
          outputTokens: 600
        }
      }
    }
  }
]

const SURROUNDINGS_PROMPT_FOOTER_TEXT =
  'min-w-0 overflow-x-clip text-ellipsis text-2xs whitespace-nowrap [text-box:trim-both_cap_alphabetic]'

function SurroundingsPromptTelemetryFooter(): React.JSX.Element {
  return (
    <div className="shrink-0 bg-chat-pane">
      <div className="native-chat-composer-gutter pb-3">
        <div className="mx-auto flex h-5.5 w-full max-w-(--chat-content-max-width) min-w-0 items-center px-3 text-2xs text-chat-foreground-faint">
          <span className="ml-auto flex min-w-0 shrink items-center empty:hidden">
            <NativeChatComposerTelemetryBadge textClassName={SURROUNDINGS_PROMPT_FOOTER_TEXT} />
          </span>
        </div>
      </div>
    </div>
  )
}

function buildSurroundingsWorkspaceStore() {
  const repo: Repo = {
    id: 'surroundings-repo',
    path: '/workspace/orca',
    displayName: 'orca',
    badgeColor: '',
    addedAt: 1,
    kind: 'git',
    executionHostId: 'local'
  }
  const workspace: Worktree = {
    id: `${repo.id}::${repo.path}`,
    repoId: repo.id,
    hostId: 'local',
    instanceId: 'surroundings-instance',
    path: repo.path,
    displayName: 'orca',
    branch: 'feat/composer-layout',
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
          id: 'surroundings-tab',
          entityId: 'surroundings-session',
          contentType: 'agent-session' as const,
          agentSessionAgent: 'codex' as const,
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

function setupSurroundingsMachine(): void {
  useAppStore.setState((state) => ({
    settings: { ...getDefaultSettings('/home/fixture'), ...state.settings, machineName: '' }
  }))
}

function scene(
  width: number,
  { open = false, question = false, bare = false, usage, stopped = true, prompt, zh = false }: Scene
) {
  const awaitingInput = Boolean(question || prompt)
  const sessionId = `surroundings-${width}-${awaitingInput ? 'waiting' : 'idle'}`
  return defineFixture({
    store: buildSurroundingsWorkspaceStore(),
    setup: setupSurroundingsMachine,
    // Size the pane itself so ComponentFixtureFrame's outer padding does not steal from 320/390/720.
    render: () => (
      <div style={{ width }}>
        <NativeChatSessionTelemetryProvider
          sessionId={sessionId}
          journalItems={SURROUNDINGS_TELEMETRY_TURNS}
          isWorking={false}
          awaitingInput={awaitingInput}
          contextUsage={{
            usedTokens: 42_000,
            windowTokens: 200_000,
            percentage: 21,
            estimated: true,
            categories: []
          }}
        >
          <UsageLimitFixtureProviders state={usage} active={stopped}>
            {(block) => (
              <NativeChatUsageLimitDock
                messages={usageLimitFixtureMessages(block)}
                agentName={usage.agent}
                joinTo={question || prompt ? 'prompt' : 'composer'}
              >
                {workerDockFixturePane(
                  bare ? null : <Tray open={open} rows={running} />,
                  question || prompt ? 'both' : bare ? undefined : 'queue',
                  {
                    goal: bare ? undefined : goal,
                    find: bare ? undefined : (rootRef) => <FindBar rootRef={rootRef} />,
                    queued: 2,
                    tasks: !bare,
                    hosted: true,
                    dockTranscript: true,
                    promptReplacesComposer: true,
                    composer: (
                      <RealComposer
                        workspaceFooter={
                          <NativeChatComposerWorkspace terminalTabId="surroundings-tab" />
                        }
                      />
                    ),
                    promptCard: prompt ? <PromptCard kind={prompt} /> : undefined,
                    promptFooter: awaitingInput ? <SurroundingsPromptTelemetryFooter /> : undefined
                  }
                )}
              </NativeChatUsageLimitDock>
            )}
          </UsageLimitFixtureProviders>
        </NativeChatSessionTelemetryProvider>
      </div>
    ),
    interact: async (frame) => {
      await setRendererUiLanguage(zh === 'zh-Hant' ? 'zh-Hant' : zh ? 'zh' : 'en')
      await (prompt === 'folded' ? foldQuestion(frame) : bare ? undefined : showJumpToLatest(frame))
    }
  })
}

export const limit320 = scene(320, { usage: limitHit })
export const limit390 = scene(390, { usage: limitHit })
export const limit720 = scene(720, { usage: limitHit })
export const auto320 = scene(320, { usage: autoOn })
export const auto390 = scene(390, { usage: autoOn })
export const auto720 = scene(720, { usage: autoOn })
export const noReset320 = scene(320, { usage: noReset })
export const noReset390 = scene(390, { usage: noReset })
export const noReset720 = scene(720, { usage: noReset })
export const back320 = scene(320, { usage: back })
export const back390 = scene(390, { usage: back })
export const back720 = scene(720, { usage: back })
export const resumed320 = scene(320, { usage: limitHit, stopped: false })
export const resumed390 = scene(390, { usage: limitHit, stopped: false })
export const resumed720 = scene(720, { usage: limitHit, stopped: false })
export const open320 = scene(320, { open: true, usage: limitHit })
export const open390 = scene(390, { open: true, usage: limitHit })
export const open720 = scene(720, { open: true, usage: limitHit })
export const question320 = scene(320, { question: true, usage: back })
export const question390 = scene(390, { question: true, usage: back })
export const question720 = scene(720, { question: true, usage: back })
export const bare320 = scene(320, { bare: true, usage: limitHit })
export const bare390 = scene(390, { bare: true, usage: limitHit })
export const bare720 = scene(720, { bare: true, usage: limitHit })
export const bareBack320 = scene(320, { bare: true, usage: back })
export const bareBack390 = scene(390, { bare: true, usage: back })
export const bareBack720 = scene(720, { bare: true, usage: back })
export const approval320 = scene(320, { prompt: 'approval', usage: limitHit })
export const approval390 = scene(390, { prompt: 'approval', usage: limitHit })
export const approval720 = scene(720, { prompt: 'approval', usage: limitHit })
export const folded320 = scene(320, { prompt: 'folded', usage: back })
export const folded390 = scene(390, { prompt: 'folded', usage: back })
export const folded720 = scene(720, { prompt: 'folded', usage: back })
export const zhLimit320 = scene(320, { usage: limitHit, zh: true })
export const zhAuto390 = scene(390, { usage: autoOn, zh: true })
export const zhBack720 = scene(720, { usage: back, zh: true })
export const zhQuestion390 = scene(390, { question: true, usage: back, zh: true })
export const zhHantLimit320 = scene(320, { usage: limitHit, zh: 'zh-Hant' })
export const backScheduled390 = scene(390, { usage: backScheduled })
export const unknownScheduled390 = scene(390, { usage: noResetScheduled })
