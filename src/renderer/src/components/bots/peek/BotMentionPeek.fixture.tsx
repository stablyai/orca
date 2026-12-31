import { useMemo, useRef, useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Bot } from '#shared/bot-types'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '@/components/native-chat/appearance/native-chat-appearance-style'
import { NativeChatAssistantMessageRow } from '@/components/native-chat/messages/rows/NativeChatAssistantMessageRow'
import { NativeChatUserMessageRow } from '@/components/native-chat/messages/rows/NativeChatUserMessageRow'
import { NativeChatMentionNamesContext } from '@/components/native-chat/native-chat-markdown-mentions'
import { NativeChatClickableBotsContext } from '@/components/native-chat/NativeChatClickableBotMention'
import type { NativeChatLiveSession } from '@/components/native-chat/session/terminal/read/native-chat-live-session-contract'
import { BotMentionPeekSurface } from './BotMentionPeekSurface'

const T0 = 1_800_000_000_000
const BUILD_SERVER_HOST: ExecutionHostId = 'runtime:env-build-server'

function makeBot(
  overrides: Omit<Partial<Bot>, 'hostId'> & Pick<Bot, 'id' | 'name'> & { hostId?: ExecutionHostId }
): Bot {
  const { hostId = 'local', ...rest } = overrides
  return stampBotHost(hostId, {
    hostId: 'local',
    folder: overrides.id,
    folderWorkspaceId: `fw-${overrides.id}`,
    agent: 'claude',
    avatar: 'mascot:D1',
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `session-${overrides.id}`,
    createdAt: 1,
    updatedAt: 1,
    ...rest
  })
}

const BILLING_BOT = makeBot({
  id: 'billing-bot',
  name: 'Billing Bot',
  avatar: 'mascot:D2'
})

const SECURITY_BOT = makeBot({
  id: 'security-bot',
  name: 'Security Bot',
  hostId: BUILD_SERVER_HOST,
  avatar: 'mascot:D3'
})

const LOCAL_DEPLOY_BOT = makeBot({
  id: 'deploy-local',
  name: 'Deploy Bot',
  avatar: 'mascot:D4'
})

const REMOTE_DEPLOY_BOT = makeBot({
  id: 'deploy-remote',
  name: 'Deploy Bot',
  hostId: BUILD_SERVER_HOST,
  avatar: 'mascot:D5'
})

const ALL_BOTS: readonly Bot[] = [BILLING_BOT, SECURITY_BOT, LOCAL_DEPLOY_BOT, REMOTE_DEPLOY_BOT]

const HOST_LABELS: ReadonlyMap<ExecutionHostId, string> = new Map([
  [BUILD_SERVER_HOST, 'Build Server']
])

const MENTION_NAMES = ['Billing Bot', 'Security Bot', 'Deploy Bot'] as const

const USER_PROMPT: NativeChatMessage = {
  id: 'msg-user-1',
  role: 'user',
  source: 'transcript',
  timestamp: T0,
  blocks: [
    {
      type: 'text',
      text: 'Can we cut the release candidate for SampleApp today? Check [Bot: Billing Bot](bot:billing-bot) and [Bot: Security Bot](bot:security-bot@env-build-server).'
    }
  ]
}

const ASSISTANT_REPLY: NativeChatMessage = {
  id: 'msg-assistant-1',
  role: 'assistant',
  source: 'transcript',
  timestamp: T0 + 4_000,
  blocks: [
    {
      type: 'text',
      text:
        'Billing Bot hit a blocker and has already escalated the choice to you. ' +
        'Security Bot finished its dependency check, and @Deploy Bot is standing by once approved.\n\n' +
        'Code and links stay untouched: `Billing Bot`, https://example.com/Billing-Bot, and src/Billing Bot/index.ts.'
    }
  ]
}

const BILLING_PEEK_SESSION: NativeChatLiveSession = {
  agent: 'claude',
  sessionId: 'session-billing-bot',
  status: 'ready',
  readPhase: 'ready',
  hasMore: false,
  loadingEarlier: false,
  olderHistoryGeneration: 0,
  loadEarlier: async () => 'applied',
  messages: [
    {
      id: 'peek-1',
      role: 'user',
      source: 'transcript',
      timestamp: T0 - 120_000,
      blocks: [
        {
          type: 'text',
          text: 'Verify invoice webhooks and tax rounding for SampleApp v2.4 before the release cut.'
        }
      ]
    },
    {
      id: 'peek-2',
      role: 'assistant',
      source: 'transcript',
      timestamp: T0 - 60_000,
      blocks: [
        {
          type: 'text',
          text:
            '**Blocker found in staging webhook retry queue:**\n\n' +
            '1. Two legacy enterprise tenants still expect `tax_minor_units` as an integer string.\n' +
            '2. Switching to strict numeric JSON breaks replay compatibility unless we gate it behind a feature flag.\n\n' +
            'Escalated for your decision:\n' +
            '- **Option A (Recommended):** Ship v2.4 with compatibility flag enabled by default and migrate both tenants next week.\n' +
            '- **Option B:** Hold the release until both tenants confirm schema upgrade.'
        }
      ]
    }
  ]
}

function ConversationFixture({
  initialPeekBot = null,
  offlineError = null,
  peekContentClassName
}: {
  initialPeekBot?: Bot | null
  offlineError?: string | null
  peekContentClassName?: string
}): React.JSX.Element {
  const [peekBot, setPeekBot] = useState<Bot | null>(initialPeekBot)
  const userRef = useRef<HTMLDivElement>(null)
  const replyRef = useRef<HTMLDivElement>(null)
  const userContent = deriveNativeChatRowContent(USER_PROMPT.blocks)
  const replyContent = deriveNativeChatRowContent(ASSISTANT_REPLY.blocks)

  const clickableBotsValue = useMemo(
    () => ({
      bots: ALL_BOTS,
      activeHostId: 'local' as const,
      hostLabels: HOST_LABELS,
      onPeek: (request: { botId: string; hostId: ExecutionHostId }) => {
        const matched =
          ALL_BOTS.find(
            (candidate) => candidate.id === request.botId && candidate.hostId === request.hostId
          ) ?? null
        setPeekBot(matched)
      },
      onJump: () => undefined
    }),
    []
  )

  return (
    <NativeChatClickableBotsContext.Provider value={clickableBotsValue}>
      <NativeChatMentionNamesContext.Provider value={MENTION_NAMES}>
        <div
          className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} @container flex min-h-[420px] flex-col gap-4 p-6`}
          style={nativeChatAppearanceStyle({})}
        >
          <NativeChatUserMessageRow
            message={USER_PROMPT}
            markdown={userContent.markdown}
            prose={userContent.prose}
            rowRef={userRef}
            onRefolded={() => undefined}
          />
          <NativeChatAssistantMessageRow
            props={{
              message: ASSISTANT_REPLY,
              expandSignal: false,
              endsResponse: true,
              latestResponse: true,
              onScrollMessageToTop: () => undefined
            }}
            content={replyContent}
            run={undefined}
            rowRef={replyRef}
          />
        </div>
        {peekBot ? (
          <BotMentionPeekSurface
            open
            onOpenChange={(open) => {
              if (!open) {
                setPeekBot(null)
              }
            }}
            bot={peekBot}
            hostLabel={HOST_LABELS.get(peekBot.hostId) ?? null}
            session={offlineError ? null : BILLING_PEEK_SESSION}
            needsDecision={!offlineError && peekBot.id === BILLING_BOT.id}
            errorMessage={offlineError}
            onJumpToBot={() => setPeekBot(null)}
            contentClassName={peekContentClassName}
            windowAction={{
              kind: 'new-window',
              disabled: Boolean(offlineError),
              onTrigger: () => undefined
            }}
          />
        ) : null}
      </NativeChatMentionNamesContext.Provider>
    </NativeChatClickableBotsContext.Provider>
  )
}

export const inlineMentions = defineFixture({
  width: 760,
  render: () => <ConversationFixture />
})

export const ambiguousMenu = defineFixture({
  width: 760,
  render: () => <ConversationFixture />,
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>(
      '[data-orca-bot-mention-ambiguous="true"]'
    )
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})

export const peekLightbox = defineFixture({
  width: 960,
  render: () => <ConversationFixture initialPeekBot={BILLING_BOT} />
})

export const peekNarrow = defineFixture({
  width: 480,
  render: () => (
    <ConversationFixture initialPeekBot={BILLING_BOT} peekContentClassName="sm:max-w-[420px]" />
  )
})

export const peekRemoteOffline = defineFixture({
  width: 960,
  render: () => (
    <ConversationFixture
      initialPeekBot={SECURITY_BOT}
      offlineError="Build Server is offline. Reconnect the paired host to read Security Bot's live chat."
    />
  )
})
