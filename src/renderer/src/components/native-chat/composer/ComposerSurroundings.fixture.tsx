import { useRef } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { NativeChatStructuredPromptCard } from '../prompts/NativeChatStructuredPromptCard'
import { NativeChatComposerTabStrip } from './controls/NativeChatComposerTabStrip'
import { workerDockFixturePane } from '../tools/tasks/dock/worker-dock-pane-fixture'
import {
  FindBar,
  RealComposer,
  Tray,
  goal,
  running
} from '../tools/tasks/dock/worker-dock-stack-fixture'
import { NativeChatUsageLimitDock } from '../usage/NativeChatUsageLimitDock'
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
  delay?: 'menu' | 'pending' | 'edit' | 'hold' | 'cancel'
  ru?: boolean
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
  /** Override which tray rows appear (for 1-row, 2-row, 4-row stack coverage). */
  trayRows?: { tasks?: boolean; goal?: boolean; mcp?: boolean; queue?: boolean }
}

const mcpRow = (
  <NativeChatComposerTabStrip layout="row" data-native-chat-mcp-tray="">
    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
      MCP servers <span className="font-normal text-muted-foreground">· 2 connected</span>
    </span>
  </NativeChatComposerTabStrip>
)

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

function scene(
  width: number,
  {
    open = false,
    delay,
    ru,
    question = false,
    bare = false,
    usage,
    stopped = true,
    prompt,
    zh = false,
    trayRows
  }: Scene
) {
  const showTasks = trayRows ? Boolean(trayRows.tasks) : !bare
  const showGoal = trayRows ? Boolean(trayRows.goal) : !bare
  const showMcp = trayRows ? Boolean(trayRows.mcp) : false
  const showQueue = trayRows ? Boolean(trayRows.queue) : !bare
  return defineFixture({
    // Size the pane itself so ComponentFixtureFrame's outer padding does not steal from 320/390/720.
    render: () => (
      <div style={{ width }}>
        <UsageLimitFixtureProviders state={usage} active={stopped}>
          {(block) => (
            <NativeChatUsageLimitDock
              messages={usageLimitFixtureMessages(block)}
              agentName={usage.agent}
              joinTo={question || prompt ? 'prompt' : 'composer'}
            >
              {workerDockFixturePane(
                bare ? null : <Tray open={open} rows={running} />,
                question || prompt
                  ? showQueue
                    ? 'both'
                    : 'question'
                  : showQueue
                    ? 'queue'
                    : undefined,
                {
                  goal: showGoal ? goal : undefined,
                  mcp: showMcp ? mcpRow : undefined,
                  find: bare ? undefined : (rootRef) => <FindBar rootRef={rootRef} />,
                  queued: 2,
                  tasks: showTasks,
                  hosted: true,
                  dockTranscript: true,
                  promptReplacesComposer: true,
                  composer: <RealComposer {...delayedExample(delay)} />,
                  promptCard: prompt ? <PromptCard kind={prompt} /> : undefined
                }
              )}
            </NativeChatUsageLimitDock>
          )}
        </UsageLimitFixtureProviders>
      </div>
    ),
    interact: async (frame) => {
      await setRendererUiLanguage(ru ? 'ru' : zh === 'zh-Hant' ? 'zh-Hant' : zh ? 'zh' : 'en')
      if (delay === 'edit') {
        frame.querySelector<HTMLButtonElement>('[data-chat-timer-edit]')?.click()
      }
      if (delay === 'menu') {
        frame.querySelector<HTMLButtonElement>('[data-composer-control="send-in"] button')?.click()
      }
      await (prompt === 'folded' ? foldQuestion(frame) : bare ? undefined : showJumpToLatest(frame))
    }
  })
}

function delayedExample(delay: Scene['delay']) {
  if (!delay) {
    return {}
  }
  const text = 'Check the last 20 seconds of server logs for the Save error.'
  const noop = () => {}
  return delay === 'menu'
    ? {
        draft: text,
        sendIn: { target: { agent: 'codex', epoch: 'demo', turnId: 'running' }, send: noop }
      }
    : {
        timers: [
          {
            id: 'demo',
            revision: 1,
            dueAt: Date.now() + 15000,
            text,
            steer: true,
            state: delay === 'hold' || delay === 'cancel' ? ('held' as const) : ('armed' as const),
            unsaved:
              delay === 'hold' || delay === 'cancel'
                ? { intent: delay, retry: async () => true }
                : undefined,
            attachmentCount: 0,
            sendNow: async () => {},
            pause: async () => true,
            save: async () => true,
            cancel: async () => true,
            detach: noop
          }
        ]
      }
}

export const timerPauseRu320 = scene(320, {
  usage: back,
  stopped: false,
  bare: true,
  ru: true,
  delay: 'hold'
})
export const timerCancel390 = scene(390, {
  usage: back,
  stopped: false,
  bare: true,
  delay: 'cancel'
})
export const timerPause720 = scene(720, { usage: back, stopped: false, bare: true, delay: 'hold' })
export const timer320 = scene(320, { usage: back, stopped: false, delay: 'pending' })
export const timer390 = scene(390, { usage: back, stopped: false, delay: 'pending' })
export const timer720 = scene(720, { usage: back, stopped: false, delay: 'pending' })
export const timerEdit390 = scene(390, { usage: back, stopped: false, bare: true, delay: 'edit' })
export const timerEditRu320 = scene(320, {
  usage: back,
  stopped: false,
  bare: true,
  ru: true,
  delay: 'edit'
})
export const timerMenu320 = scene(320, { usage: back, stopped: false, bare: true, delay: 'menu' })
export const timerMenuRu320 = scene(320, {
  usage: back,
  stopped: false,
  bare: true,
  delay: 'menu',
  ru: true
})
export const timerMenu390 = scene(390, { usage: back, stopped: false, bare: true, delay: 'menu' })
export const timerMenu720 = scene(720, { usage: back, stopped: false, bare: true, delay: 'menu' })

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
export const trayOneRow390 = scene(390, {
  usage: back,
  stopped: false,
  trayRows: { tasks: true }
})
export const trayTwoRows390 = scene(390, {
  usage: back,
  stopped: false,
  trayRows: { tasks: true, queue: true }
})
export const trayFourRows390 = scene(390, {
  usage: back,
  stopped: false,
  trayRows: { tasks: true, goal: true, mcp: true, queue: true }
})
export const trayFourRows720 = scene(720, {
  usage: back,
  stopped: false,
  trayRows: { tasks: true, goal: true, mcp: true, queue: true }
})
