import { useMemo } from 'react'
import '../../appearance/native-chat-appearance.css'
import {
  NativeChatDisclosureContext,
  useNativeChatDisclosures
} from '../disclosure/native-chat-disclosure-store'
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
} from '../../../../../../shared/bots/bot-look-around-off-note'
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
  CODEX_MODEL_REROUTE_FRAME_KIND,
  codexModelRerouteText
} from '../../../../../../shared/native-chat/transcript/notices/codex-model-reroute'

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

function guardianReview(text: string): NativeChatTextBlock {
  const head = JSON.stringify({ message: text })
  return {
    type: 'text',
    text,
    tone: 'warning',
    providerFrame: {
      provider: 'codex',
      kind: 'notification:guardianWarning',
      payload: { head, byteLength: head.length, digest: 'synthetic', truncated: false }
    }
  }
}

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

function codexFrame(kind: string, head: string, byteLength = head.length) {
  return {
    provider: 'codex',
    kind,
    payload: { head, byteLength, digest: 'synthetic', truncated: byteLength > head.length }
  }
}

const collapsedNotices: NativeChatTextBlock[] = [
  {
    type: 'text',
    tone: 'warning',
    text: 'Claude hit a temporary problem and is retrying. Retry 2 of 10.\nLast error: HTTP 529 overloaded.',
    failure: {
      kind: 'providerRetrying',
      detail: { text: '{"type":"system","subtype":"api_retry"}', audience: 'log' },
      retry: { error: 'overloaded', status: 529, attempt: 2, maxRetries: 10 }
    }
  },
  {
    type: 'text',
    tone: 'warning',
    text: 'Codex is retrying: stream disconnected before completion.',
    failure: {
      kind: 'providerRetrying',
      detail: { text: 'stream disconnected before completion', audience: 'person' }
    },
    providerFrame: codexFrame(
      'notification:error',
      JSON.stringify({
        error: { message: 'stream disconnected before completion', codexErrorInfo: 'other' },
        willRetry: true,
        threadId: 'synthetic-thread-0000000000000000000000000000000000000000000000000000'
      }).repeat(12),
      48_213
    )
  },
  {
    type: 'text',
    tone: 'warning',
    text: 'Unknown key `experimental_resume` in config.toml; it will be ignored.',
    providerFrame: codexFrame(
      'notification:configWarning',
      '{"summary":"Unknown key `experimental_resume` in config.toml; it will be ignored."}'
    )
  },
  {
    type: 'text',
    tone: 'notice',
    text: '`approval_policy = "on-failure"` is deprecated and will be removed.',
    providerFrame: codexFrame(
      'notification:deprecationNotice',
      '{"summary":"`approval_policy = \\"on-failure\\"` is deprecated and will be removed."}'
    )
  }
]

function CollapsedNotices() {
  return (
    <div className="native-chat-appearance space-y-2 p-4">
      {collapsedNotices.map((block) => (
        <NativeChatNoticeRow key={block.text} block={block} />
      ))}
    </div>
  )
}

export const collapsedNoticesClosed = defineFixture({
  width: 720,
  render: () => <CollapsedNotices />
})

export const collapsedNoticesOpened = defineFixture({
  width: 720,
  render: () => <CollapsedNotices />,
  interact: (frame) => {
    frame.querySelectorAll('summary').forEach((summary) => summary.click())
  }
})

function StoredRetryNotice() {
  const store = useNativeChatDisclosures()
  return (
    <NativeChatDisclosureContext.Provider value={store}>
      <div className="native-chat-appearance p-4">
        <NativeChatNoticeRow
          block={collapsedNotices[1]!}
          disclosureKeys={['synthetic-retry:notice']}
        />
        <output data-disclosure-choice={String(store.read('synthetic-retry:notice'))} />
      </div>
    </NativeChatDisclosureContext.Provider>
  )
}

export const storedRetryNotice = defineFixture({
  width: 720,
  render: () => <StoredRetryNotice />
})
