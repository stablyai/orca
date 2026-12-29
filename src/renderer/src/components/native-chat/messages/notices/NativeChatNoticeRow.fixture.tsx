import { useMemo } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { i18n } from '../../../../i18n/i18n'
import { agentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import type { NativeChatTextBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'
import {
  lookAroundOffNoteBody,
  tidyUpOffNoteBody,
  type LookAroundOffNote
} from '../../../../../../shared/bots/look-around/bot-look-around-off-note'
import { CODEX_AUTO_REVIEW_COMPLETED_FRAME } from '#shared/agent-session/requests/approvals/codex-auto-review-denial'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { NativeChatHostSetupContext } from '../../host-access/native-chat-host-setup'
import { AGENT_SESSION_HOST_STATUS_COPY } from '../../../../../../shared/agent-session/view/agent-session-host-status-rows'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../../../shared/agent-session/journal/agent-session-turn-notice'
import {
  AGENT_ACCOUNT_SWITCH_FRAME_KIND,
  agentAccountSwitchText,
  type AgentAccountSwitchNotice
} from '../../../../../../shared/native-chat/transcript/notices/agent-account-switch-notice'
import {
  AGENT_PERMISSION_NEXT_MESSAGE_FRAME_KIND,
  agentPermissionNextMessageText
} from '../../../../../../shared/native-chat/transcript/notices/agent-permission-next-message-notice'
import {
  BOT_OFFLINE_SKILLS_FRAME_KIND,
  botOfflineSkillsText
} from '#shared/native-chat/transcript/notices/bot-offline-skills-notice'
import {
  CODEX_MODEL_REROUTE_FRAME_KIND,
  codexModelRerouteText
} from '../../../../../../shared/native-chat/transcript/notices/codex-model-reroute'
import {
  PI_GOAL_EVENT_FRAME_KIND,
  PI_GOAL_EVENT_FRAME_PROVIDER,
  PI_GOAL_EVENT_PRESENTATION,
  piGoalEventSummaryText,
  type PiGoalEventDetails
} from '../../../../../../shared/native-chat/transcript/notices/pi-goal-event'

export const codexFailures = defineFixture({
  width: 440,
  interact: async () => {
    await i18n.changeLanguage('fr')
  },
  render: () => (
    <div className="space-y-3 p-4">
      {(
        [
          'providerUnavailable',
          'providerSafetyStopped',
          'providerResponseFailed',
          'modelUnavailable'
        ] as const
      ).map((kind) => (
        <NativeChatNoticeRow
          key={kind}
          agentName="Codex"
          block={{
            type: 'text',
            tone: 'failure',
            ...agentSessionFailureWords(agentSessionFailureFact(kind), {
              agentName: 'Codex',
              surface: 'row'
            }),
            providerFrame: {
              provider: 'codex',
              kind: 'notification:error',
              payload: {
                head: '{"message":"Provider diagnostic"}',
                byteLength: 33,
                digest: 'fixture',
                truncated: false
              }
            }
          }}
        />
      ))}
    </div>
  )
})

function agentNotice(
  provider: 'claude' | 'codex',
  kind: string,
  text: string,
  payload: unknown = { message: text }
): NativeChatTextBlock {
  const head = JSON.stringify(payload)
  return {
    type: 'text',
    text,
    tone: 'warning',
    providerFrame: {
      provider,
      kind,
      payload: { head, byteLength: head.length, digest: 'synthetic', truncated: false }
    }
  }
}

const guardianReview = (text: string) => agentNotice('codex', 'notification:guardianWarning', text)

const reviews = [
  guardianReview(
    'Automatic approval review approved (risk: medium, authorization: high): Read-only status query.'
  ),
  guardianReview(
    'Automatic approval review denied (risk: high, authorization: low): Writes outside the workspace.'
  )
]

function GuardianReviewNotices() {
  return (
    <div className="native-chat-appearance space-y-2 p-4">
      {reviews.map((block) => (
        <NativeChatNoticeRow key={block.text} block={block} />
      ))}
    </div>
  )
}

// Each notice sits in a chat that has since switched to the other agent.
export const reviewsAfterAgentSwitch = defineFixture({
  width: 720,
  render: () => (
    <div className="native-chat-appearance space-y-2 p-4">
      <NativeChatNoticeRow
        agentName="Codex"
        block={agentNotice('claude', 'message:system:permission_denied', 'Denied: Bash')}
      />
      {[
        ...reviews,
        agentNotice('codex', 'notification:configWarning', 'Unknown setting in config.toml'),
        agentNotice('codex', 'notification:deprecationNotice', 'This option is deprecated'),
        agentNotice('codex', CODEX_AUTO_REVIEW_COMPLETED_FRAME, 'Automatic review denied', {
          threadId: 'thread-1',
          review: { status: 'denied', rationale: 'Writes outside the workspace.' },
          action: { type: 'networkAccess', target: 'example.com' }
        })
      ].map((block) => (
        <NativeChatNoticeRow key={block.text} agentName="Claude" block={block} />
      ))}
    </div>
  )
})

const DENIED_THREAD = 'codex-thread-1'
const DENIAL_CHAT = 'denial-chat'
const DENIAL_OWNER = {
  target: { kind: 'local' as const },
  sessionId: DENIAL_CHAT,
  worktreeId: 'demo'
}

function stubCurrentConversation(agent: string, id: string): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only these fields.
  const summary = {
    sessionId: DENIAL_CHAT,
    agent,
    providerSession: { key: 'session_id', id }
  } as AgentSessionStatusSummary
  Object.assign(getStructuredAgentSessionStatusFeed({ kind: 'local' }), {
    activate: () => () => {},
    getSnapshot: () => new Map([[DENIAL_CHAT, summary]]),
    subscribeSession: () => () => {}
  })
}

function DenialInCurrentChat() {
  return (
    <NativeChatVisualOwnerContext.Provider value={DENIAL_OWNER}>
      <div className="native-chat-appearance p-4">
        <NativeChatNoticeRow
          messageId="denial"
          block={agentNotice(
            'codex',
            CODEX_AUTO_REVIEW_COMPLETED_FRAME,
            'Automatic review denied',
            {
              threadId: DENIED_THREAD,
              reviewId: 'review-1',
              review: { status: 'denied', rationale: 'Sends data to an outside site.' },
              action: { type: 'networkAccess', target: 'example.com' }
            }
          )}
        />
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
}

export const denialInItsConversation = defineFixture({
  width: 720,
  setup: () => stubCurrentConversation('codex', DENIED_THREAD),
  render: () => <DenialInCurrentChat />
})

export const denialAfterSwitchToClaude = defineFixture({
  width: 720,
  setup: () => stubCurrentConversation('claude', 'claude-session-1'),
  render: () => <DenialInCurrentChat />
})

export const denialBackOnCodexInNewThread = defineFixture({
  width: 720,
  setup: () => stubCurrentConversation('codex', 'codex-thread-2'),
  render: () => <DenialInCurrentChat />
})

export const guardianReviewsCollapsed = defineFixture({
  width: 720,
  render: () => <GuardianReviewNotices />
})

export const guardianReviewsExpanded = defineFixture({
  width: 720,
  render: () => <GuardianReviewNotices />,
  interact: (frame) => {
    frame.querySelectorAll('summary').forEach((summary) => summary.click())
  }
})

function ContextNotes(): React.JSX.Element {
  const at = Date.parse('2026-11-14T17:55:00Z')
  const notes: NativeChatTextBlock[] = [
    { type: 'text', text: '', botContext: { botId: 'b1', changed: ['memory'] } },
    { type: 'text', text: '', botContext: { botId: 'b1', changed: ['soul'] } },
    { type: 'text', text: '', botContext: { botId: 'b1', changed: ['soul', 'memory'] } }
  ]
  return (
    <div className="flex flex-col gap-1 bg-chat-pane p-4">
      {notes.map((block, index) => (
        <NativeChatNoticeRow
          key={block.botContext?.changed.join()}
          block={block}
          timestamp={at + index * 60_000}
        />
      ))}
    </div>
  )
}

export const contextNotes = defineFixture({ width: 600, render: () => <ContextNotes /> })

export const contextNotesNarrow = defineFixture({ width: 340, render: () => <ContextNotes /> })

// The Home Chat lines failed looks and tidy-ups leave when they turn themselves off.
function LookAroundOffNotes(): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1 bg-chat-pane p-4">
      {[10, 1].map((count) => (
        <NativeChatNoticeRow key={count} block={lookAroundOffNoteBlock({ botId: 'b1', count })} />
      ))}
      <NativeChatNoticeRow block={tidyUpOffNoteBlock()} />
    </div>
  )
}

function lookAroundOffNoteBlock(note: LookAroundOffNote): NativeChatTextBlock {
  const { text, presentation, lookAroundOff } = lookAroundOffNoteBody(note)
  return { type: 'text', text, presentation, lookAroundOff }
}

function tidyUpOffNoteBlock(): NativeChatTextBlock {
  const { text, presentation, tidyUpOff } = tidyUpOffNoteBody({
    botId: 'b1',
    count: 10,
    error: 'The agent exited before it answered.'
  })
  return { type: 'text', text, presentation, tidyUpOff }
}

export const lookAroundOff = defineFixture({ width: 600, render: () => <LookAroundOffNotes /> })

function AccountSwitchNote({ notice }: { notice: AgentAccountSwitchNotice }): React.JSX.Element {
  const head = JSON.stringify(notice)
  // The row the host writes into a chat about its saved account.
  const block: NativeChatTextBlock = {
    type: 'text',
    text: agentAccountSwitchText(notice),
    tone: 'notice',
    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
    providerFrame: {
      provider: 'orca',
      kind: AGENT_ACCOUNT_SWITCH_FRAME_KIND,
      payload: { head, byteLength: head.length, digest: 'synthetic', truncated: false }
    }
  }
  return (
    <div className="bg-chat-pane p-4">
      <NativeChatNoticeRow block={block} agentName="Antigravity" />
    </div>
  )
}

// A bot's chat that started without the skills of its offline WSL projects.
export const offlineSkills = defineFixture({
  width: 600,
  render: () => {
    const notice = { bot: 'Scout', inWsl: ['api', 'web'], onDrive: ['tools'] }
    const head = JSON.stringify(notice)
    return (
      <div className="bg-chat-pane p-4">
        <NativeChatNoticeRow
          block={{
            type: 'text',
            text: botOfflineSkillsText(notice),
            tone: 'notice',
            presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
            providerFrame: {
              provider: 'orca',
              kind: BOT_OFFLINE_SKILLS_FRAME_KIND,
              payload: { head, byteLength: head.length, digest: 'synthetic', truncated: false }
            }
          }}
          agentName="Claude"
        />
      </div>
    )
  }
})

// A chat still running a turn when the account was switched.
export const accountSwitch = defineFixture({
  width: 600,
  render: () => (
    <AccountSwitchNote notice={{ from: 'personal@example.com', to: 'work@example.com' }} />
  )
})

// A chat that couldn't start on the selected account.
export const accountNotMoved = defineFixture({
  width: 600,
  render: () => (
    <AccountSwitchNote
      notice={{
        to: 'work@example.com',
        reason:
          "Checking agy's login for the selected account could ask for keychain access, so it was left as it is."
      }}
    />
  )
})

// A Claude chat where Full access was picked during a running reply that can't take it live.
export const permissionNextMessage = defineFixture({
  width: 600,
  render: () => {
    const notice = { mode: 'full-access' as const, agent: 'claude' }
    const head = JSON.stringify(notice)
    const block: NativeChatTextBlock = {
      type: 'text',
      text: agentPermissionNextMessageText(notice),
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
      providerFrame: {
        provider: 'orca',
        kind: AGENT_PERMISSION_NEXT_MESSAGE_FRAME_KIND,
        payload: { head, byteLength: head.length, digest: 'synthetic', truncated: false }
      }
    }
    return (
      <div className="native-chat-appearance bg-chat-pane p-4">
        <NativeChatNoticeRow block={block} agentName="Claude" />
      </div>
    )
  }
})

function OutdatedAgyNotice({
  phase = 'idle',
  updated = false
}: {
  phase?: 'idle' | 'running' | 'failed'
  updated?: boolean
}): React.JSX.Element {
  const block: NativeChatTextBlock = {
    type: 'text',
    text: AGENT_SESSION_HOST_STATUS_COPY['antigravity-outdated'],
    tone: 'warning',
    presentation: 'antigravity-outdated'
  }
  const setup = useMemo(
    () => ({
      signIn: null,
      install: null,
      update: {
        update: null,
        run:
          phase === 'running'
            ? { phase }
            : phase === 'failed'
              ? { phase, output: 'agy update failed: network error', finishedAt: 0 }
              : null,
        updated,
        start: async () => true,
        openFailure: () => {}
      }
    }),
    [phase, updated]
  )
  return (
    <NativeChatHostSetupContext.Provider value={setup}>
      <div className="native-chat-appearance bg-chat-pane p-4">
        <NativeChatNoticeRow block={block} agentName="Antigravity" />
      </div>
    </NativeChatHostSetupContext.Provider>
  )
}

export const antigravityOutdated = defineFixture({
  width: 600,
  render: () => <OutdatedAgyNotice phase="idle" />
})

export const antigravityOutdatedUpdating = defineFixture({
  width: 600,
  render: () => <OutdatedAgyNotice phase="running" />
})

export const antigravityOutdatedFailed = defineFixture({
  width: 600,
  render: () => <OutdatedAgyNotice phase="failed" />
})

export const antigravityOutdatedUpdated = defineFixture({
  width: 600,
  render: () => <OutdatedAgyNotice updated />
})

export const codexModelRerouted = defineFixture({
  width: 600,
  render: () => {
    const payload = {
      threadId: 'thread-1',
      turnId: 'turn-1',
      fromModel: 'gpt-6.2-astra',
      toModel: 'gpt-6.2-sol',
      reason: 'highRiskCyberActivity'
    }
    const head = JSON.stringify(payload)
    const block: NativeChatTextBlock = {
      type: 'text',
      text: codexModelRerouteText({ from: payload.fromModel, to: payload.toModel }),
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
      providerFrame: {
        provider: 'codex',
        kind: CODEX_MODEL_REROUTE_FRAME_KIND,
        payload: { head, byteLength: head.length, digest: 'synthetic', truncated: false }
      }
    }
    return (
      <div className="native-chat-appearance bg-chat-pane p-4">
        <NativeChatNoticeRow block={block} agentName="Codex" />
      </div>
    )
  }
})

// An ACP plan, which marks the running step `[~]`, beside a prose plan that stays markdown.
export const planDocuments = defineFixture({
  width: 520,
  render: () => (
    <div className="space-y-3 p-4">
      {[
        '- [x] Read the failing test\n- [x] Find the cause\n- [~] Fix the parser\n- [ ] Run the checks',
        '## Plan\n\nRead the failing test, then fix the parser.\n\n- [ ] Run the checks'
      ].map((text) => (
        <NativeChatNoticeRow
          key={text}
          agentName="Gemini"
          block={{ type: 'text', text, presentation: 'plan-document' }}
        />
      ))}
    </div>
  )
})

function piGoalBlock(event: PiGoalEventDetails): NativeChatTextBlock {
  const head = JSON.stringify(event)
  return {
    type: 'text',
    text: piGoalEventSummaryText(event),
    presentation: PI_GOAL_EVENT_PRESENTATION,
    providerFrame: {
      provider: PI_GOAL_EVENT_FRAME_PROVIDER,
      kind: PI_GOAL_EVENT_FRAME_KIND,
      payload: { head, byteLength: head.length, digest: 'synthetic', truncated: false }
    }
  }
}

const PI_GOAL_FIXTURE_EVENTS: PiGoalEventDetails[] = [
  {
    kind: 'continuation',
    objective:
      'Refactor the SSH auth retry loop so transient disconnects recover cleanly, verified by unit tests and a live smoke check.',
    usage: { tokensUsed: 12_400, tokenBudget: 50_000 }
  },
  {
    kind: 'complete',
    objective: 'Ship the Pi custom message decoder with desktop and mobile parity.',
    usage: { timeUsedSeconds: 185 }
  },
  {
    kind: 'budget_limited',
    objective: 'Audit remaining legacy transcript parsers for untrusted <tags> and **markdown**.',
    usage: { tokensUsed: 50_000, tokenBudget: 50_000 }
  },
  { kind: 'paused' }
]

function PiGoalEventList(): React.JSX.Element {
  const at = Date.parse('2026-11-20T15:14:00Z')
  return (
    <div className="native-chat-appearance flex flex-col gap-1 bg-chat-pane p-4">
      {PI_GOAL_FIXTURE_EVENTS.map((event, index) => (
        <NativeChatNoticeRow
          key={event.kind}
          messageId={`pi-goal-${event.kind}`}
          timestamp={at + index * 60_000}
          block={piGoalBlock(event)}
        />
      ))}
    </div>
  )
}

export const piGoalEvents = defineFixture({ width: 640, render: () => <PiGoalEventList /> })

export const piGoalEventsExpanded = defineFixture({
  width: 640,
  render: () => <PiGoalEventList />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
  }
})

export const piGoalEventsNarrow = defineFixture({ width: 340, render: () => <PiGoalEventList /> })
