import { useRef } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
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
import type { NativeChatSignInDockView } from '../pane/dock/NativeChatDockJoinedCardHost'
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
  /** Only the composer and the joined card: every other neighbour off. */
  bare?: boolean
  usage: UsageLimitFixtureState
  /** False: the chat continued, so no stop is current. */
  stopped?: boolean
  /** Optional sign-in dock card (takes priority 1 over usage-limit). */
  signIn?: NativeChatSignInDockView | null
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

function scene(
  width: number,
  {
    open = false,
    question = false,
    bare = false,
    usage,
    stopped = true,
    signIn = null,
    prompt,
    zh = false
  }: Scene
) {
  return defineFixture({
    // Size the pane itself so ComponentFixtureFrame's outer padding does not steal from 320/390/720.
    render: () => (
      <div style={{ width }}>
        <UsageLimitFixtureProviders state={usage} active={stopped && signIn === null}>
          {(block) => (
            <NativeChatUsageLimitDock
              messages={usageLimitFixtureMessages(block)}
              agentName={usage.agent}
              joinTo={question || prompt ? 'prompt' : 'composer'}
              signInDock={signIn}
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
                  composer: <RealComposer />,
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

const SIGN_IN_BTN = {
  label: 'Sign in',
  busy: false,
  description: 'Opens a terminal and runs `codex login`.',
  onClick: () => {}
}
const SIGN_IN_BTN_ZH = {
  label: '登录',
  busy: false,
  description: '打开终端并运行 `codex login`。',
  onClick: () => {}
}
const SEND_HELD = {
  kind: 'steerHeldCard' as const,
  messageId: 'm1',
  disabled: false,
  disabledReason: null
}
const RAW_DIAG =
  'Authorization: Bearer sk-ant-secret1234567890abcd\nCookie: sid=topsecret\nError at /Users/alice/.codex/auth.json?token=xyz&ok=1'

function signInDockFor(
  state: 'signedOut' | 'unconfirmed' | 'signedIn',
  opts: { agent?: string; slash?: string; send?: boolean; details?: boolean; zh?: boolean } = {}
): NativeChatSignInDockView {
  return {
    owner: 'dock',
    announcement: null,
    card: {
      agentName: opts.agent ?? 'Codex',
      state,
      signInButton: state === 'signedIn' ? null : opts.zh ? SIGN_IN_BTN_ZH : SIGN_IN_BTN,
      slashCommandStep: opts.slash,
      sendTarget: opts.send ? SEND_HELD : null,
      onSendTarget: opts.send ? () => {} : undefined,
      diagnostic: RAW_DIAG,
      defaultDetailsOpen: opts.details
    }
  }
}

const signInSignedOut = signInDockFor('signedOut')
const signInUnconfirmed = signInDockFor('unconfirmed', { send: true })
const signInUnconfirmedNoSend = signInDockFor('unconfirmed')
const signInSignedIn = signInDockFor('signedIn', { send: true })
const signInPi = signInDockFor('unconfirmed', {
  agent: 'Pi',
  slash: 'Run /login in the terminal',
  send: true
})
const signInDetails = signInDockFor('signedOut', { details: true })

export const signInSignedOut320 = scene(320, { usage: limitHit, signIn: signInSignedOut })
export const signInSignedOut390 = scene(390, { usage: limitHit, signIn: signInSignedOut })
export const signInSignedOut720 = scene(720, { usage: limitHit, signIn: signInSignedOut })
export const signInUnconfirmed360 = scene(394, { usage: limitHit, signIn: signInUnconfirmed })
export const signInUnconfirmed361 = scene(395, { usage: limitHit, signIn: signInUnconfirmed })
export const signInUnconfirmed390 = scene(390, { usage: limitHit, signIn: signInUnconfirmed })
export const signInUnconfirmed720 = scene(720, { usage: limitHit, signIn: signInUnconfirmed })
export const signInUnconfirmedNoSend390 = scene(390, {
  usage: limitHit,
  signIn: signInUnconfirmedNoSend
})
export const signInSignedIn320 = scene(320, { usage: limitHit, signIn: signInSignedIn })
export const signInSignedIn390 = scene(390, { usage: limitHit, signIn: signInSignedIn })
export const signInSignedIn720 = scene(720, { usage: limitHit, signIn: signInSignedIn })
export const signInPi320 = scene(320, { usage: limitHit, signIn: signInPi })
export const signInPi390 = scene(390, { usage: limitHit, signIn: signInPi })
export const signInQuestion390 = scene(390, {
  question: true,
  usage: limitHit,
  signIn: signInUnconfirmed
})
export const signInApproval390 = scene(390, {
  prompt: 'approval',
  usage: limitHit,
  signIn: signInSignedOut
})
export const signInFolded390 = scene(390, {
  prompt: 'folded',
  usage: limitHit,
  signIn: signInSignedIn
})
export const signInDetails390 = scene(390, { usage: limitHit, signIn: signInDetails })
export const zhSignInSignedOut320 = scene(320, {
  usage: limitHit,
  signIn: signInDockFor('signedOut', { zh: true }),
  zh: true
})
export const zhSignInUnconfirmed360 = scene(394, {
  usage: limitHit,
  signIn: signInDockFor('unconfirmed', { send: true, zh: true }),
  zh: true
})
export const zhSignInUnconfirmed361 = scene(395, {
  usage: limitHit,
  signIn: signInDockFor('unconfirmed', { send: true, zh: true }),
  zh: true
})
export const zhSignInUnconfirmed390 = scene(390, {
  usage: limitHit,
  signIn: signInDockFor('unconfirmed', { send: true, zh: true }),
  zh: true
})
export const zhSignInPi320 = scene(320, {
  usage: limitHit,
  signIn: signInDockFor('unconfirmed', {
    agent: 'Pi',
    slash: '在终端运行 /login',
    send: true,
    zh: true
  }),
  zh: true
})
