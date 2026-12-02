import { Terminal } from '@xterm/xterm'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  RetainedTerminalSubagent,
  TerminalSubagentViewState
} from '@/lib/agent-session/navigation/terminal-subagent-view-state'
import { TerminalSubagentTranscriptOverlay } from './TerminalSubagentTranscriptOverlay'

const PANE_KEY = 'tab-omp-1:leaf-1'
const TAB_ID = 'tab-omp-1'
const STARTED_AT = Date.now() - 42_000

function makeView(): TerminalSubagentViewState {
  const knownById = new Map<string, RetainedTerminalSubagent>([
    [
      'FixP4',
      {
        id: 'FixP4',
        label: 'FixP4 — Audit remote transcript routing',
        agentType: 'task',
        state: 'working',
        startedAt: STARTED_AT,
        transcriptPath:
          '/home/dan/.omp/agent/sessions/--orca--/2026-12-02T17-00-00-000Z_parent-1/FixP4.jsonl'
      }
    ],
    [
      'ScanPi',
      {
        id: 'ScanPi',
        label: 'ScanPi — Verify run-1 fallback',
        agentType: 'explore',
        state: 'completed',
        startedAt: STARTED_AT - 18_000,
        settledAt: STARTED_AT - 3_000,
        transcriptPath:
          '/home/dan/.omp/agent/sessions/--orca--/2026-12-02T17-00-00-000Z_parent-1/ScanPi.jsonl'
      }
    ]
  ])
  return {
    paneKey: PANE_KEY,
    agentId: 'FixP4',
    parentSessionId: 'parent-1',
    parentAgentType: 'omp',
    parentTranscriptPath:
      '/home/dan/.omp/agent/sessions/--orca--/2026-12-02T17-00-00-000Z_parent-1.jsonl',
    knownById
  }
}

function stubTranscriptStream(): void {
  const messages = [
    {
      id: 'm-1',
      role: 'user' as const,
      blocks: [
        {
          type: 'text' as const,
          text: 'Inspect how paired remote hosts stream OMP subagent transcripts without touching the live PTY.'
        }
      ],
      timestamp: STARTED_AT + 500,
      source: 'transcript' as const
    },
    {
      id: 'm-2',
      role: 'assistant' as const,
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
      blocks: [
        {
          type: 'text' as const,
          text: 'Checking `native-chat-session-transport.ts` and `session-file-resolver.ts` on the execution host.'
        },
        {
          type: 'tool-call' as const,
          name: 'bash',
          input:
            'pnpm test src/main/native-chat/transcript-discovery/pi-family-subagent-transcript-resolver.test.ts'
        }
      ],
      timestamp: STARTED_AT + 4_000,
      source: 'transcript' as const
    },
    {
      id: 'm-3',
      role: 'tool' as const,
      blocks: [
        {
          type: 'tool-result' as const,
          output: 'Test Files  1 passed (1)\n     Tests  3 passed (3)\n'
        }
      ],
      timestamp: STARTED_AT + 6_500,
      source: 'transcript' as const
    },
    {
      id: 'm-4',
      role: 'assistant' as const,
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
      blocks: [
        {
          type: 'text' as const,
          text: 'Verified: `nativeChat.subscribe` streams `<parent-stem>/FixP4.jsonl` read-only over the paired runtime socket while leaving the parent PTY untouched.'
        }
      ],
      timestamp: STARTED_AT + 9_000,
      source: 'transcript' as const
    }
  ]
  window.api.nativeChat.readSession = async () => ({
    messages,
    hasMore: false,
    beforeOffset: 0
  })
  window.api.nativeChat.subscribe = (_args, onFrame) => {
    queueMicrotask(() => {
      onFrame({ type: 'snapshot', messages, hasMore: false })
    })
    return () => {}
  }
}

function FixtureOverlay() {
  const pane = {
    container: document.createElement('div'),
    terminal: new Terminal()
  }
  return (
    <div className="relative h-[460px] w-full overflow-hidden rounded-md border border-border bg-background">
      <TerminalSubagentTranscriptOverlay
        pane={pane}
        paneKey={PANE_KEY}
        tabId={TAB_ID}
        openView={makeView()}
        isVisible
        isFocusedPane
        alsoCoveredByNativeChat={false}
      />
    </div>
  )
}

export const liveSubagent = defineFixture({
  width: 720,
  setup: stubTranscriptStream,
  render: () => <FixtureOverlay />
})

export const switcherMenuOpen = defineFixture({
  width: 720,
  setup: stubTranscriptStream,
  interact: (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
  },
  render: () => <FixtureOverlay />
})
