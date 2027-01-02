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
  /** A question card stands in for the composer, as a chat's does. */
  question?: boolean
  /** Only the composer and the usage-limit card: every other neighbour off. */
  bare?: boolean
  artwork?: boolean | 'corners'
  usage: UsageLimitFixtureState
  /** False: the chat continued, so no stop is current. */
  stopped?: boolean
  /** The chat's own approval, or its question folded to a strip, in place of the composer. */
  prompt?: 'approval' | 'folded'
  /** The composer stays below the card, as while an IME message is being typed. */
  held?: boolean
  /** Escape was pressed once in a running turn, so its toast floats above the composer. */
  escapeToast?: boolean
  /** Two chats taken back from this person, said on the composer. */
  endedShares?: boolean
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

const endedShareNotices = ['Draft the launch email', 'Sort the guest list'].map((title) => ({
  key: `chat-share:${title}`,
  kind: 'chat-share' as const,
  text: `“${title}” is no longer shared with you.`,
  onDismiss: () => {}
}))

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

const artworkStyle = {
  '--theme-composer-corner': 'linear-gradient(120deg, var(--muted-foreground), transparent 60%)',
  '--theme-composer-strip': 'linear-gradient(transparent 80%, var(--border) 80%)',
  '--theme-composer-sprite': 'radial-gradient(circle, var(--muted-foreground) 12%, transparent 13%)'
}

function scene(
  width: number,
  {
    open = false,
    question = false,
    bare = false,
    artwork = false,
    usage,
    stopped = true,
    prompt,
    held = false,
    escapeToast = false,
    endedShares = false,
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
      <div
        data-theme-composer-decoration={artwork === true ? 'sprite' : undefined}
        data-theme-composer-corners={artwork ? '' : undefined}
        style={{ width, ...(artwork && artworkStyle) }}
      >
        <UsageLimitFixtureProviders state={usage} active={stopped}>
          {(block) => (
            <NativeChatUsageLimitDock
              messages={usageLimitFixtureMessages(block)}
              agentName={usage.agent}
              joinTo={(question || prompt) && !held ? 'prompt' : 'composer'}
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
                  promptReplacesComposer: !held,
                  composer: (
                    <RealComposer
                      escapeStopArmed={escapeToast}
                      notices={endedShares ? endedShareNotices : undefined}
                    />
                  ),
                  promptCard: prompt ? <PromptCard kind={prompt} /> : undefined
                }
              )}
            </NativeChatUsageLimitDock>
          )}
        </UsageLimitFixtureProviders>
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
export const artwork320 = scene(320, { bare: true, usage: back, stopped: false, artwork: true })
export const artwork390 = scene(390, { bare: true, usage: back, stopped: false, artwork: true })
export const artwork720 = scene(720, { bare: true, usage: back, stopped: false, artwork: true })
export const corners390 = scene(390, {
  bare: true,
  usage: back,
  stopped: false,
  artwork: 'corners'
})
export const artworkTray390 = scene(390, { usage: back, stopped: false, artwork: true })
export const artworkLimit390 = scene(390, { bare: true, usage: limitHit, artwork: true })
export const approval320 = scene(320, { prompt: 'approval', usage: limitHit })
export const approval390 = scene(390, { prompt: 'approval', usage: limitHit })
export const approval720 = scene(720, { prompt: 'approval', usage: limitHit })
export const folded320 = scene(320, { prompt: 'folded', usage: back })
export const folded390 = scene(390, { prompt: 'folded', usage: back })
export const folded720 = scene(720, { prompt: 'folded', usage: back })
export const heldQuestion320 = scene(320, { question: true, held: true, usage: back })
export const heldQuestion390 = scene(390, { question: true, held: true, usage: back })
export const heldQuestion720 = scene(720, { question: true, held: true, usage: back })
export const heldQuestion900 = scene(900, { question: true, held: true, usage: back })
export const heldApproval320 = scene(320, { prompt: 'approval', held: true, usage: limitHit })
export const heldApproval390 = scene(390, { prompt: 'approval', held: true, usage: limitHit })
export const heldApproval720 = scene(720, { prompt: 'approval', held: true, usage: limitHit })
export const heldApproval900 = scene(900, { prompt: 'approval', held: true, usage: limitHit })
export const escapeToast320 = scene(320, { escapeToast: true, usage: back })
export const escapeToast390 = scene(390, { escapeToast: true, usage: back })
export const escapeToast720 = scene(720, { escapeToast: true, usage: back })
export const escapeToastLimit390 = scene(390, { escapeToast: true, usage: limitHit })
export const endedShares320 = scene(320, { endedShares: true, usage: limitHit })
export const endedShares390 = scene(390, { endedShares: true, usage: limitHit })
export const endedShares720 = scene(720, { endedShares: true, usage: limitHit })
export const endedSharesHeldQuestion390 = scene(390, {
  endedShares: true,
  question: true,
  held: true,
  usage: back
})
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
