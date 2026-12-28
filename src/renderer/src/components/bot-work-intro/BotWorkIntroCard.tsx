import { CarriedBotAvatar } from '@/components/bots/avatars/BotAvatar'
import { NativeChatBotNeedsYouCards } from '@/components/native-chat/bot-items/NativeChatBotNeedsYouCard'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  useNativeChatAppearanceStyle
} from '@/components/native-chat/appearance/native-chat-appearance-style'
import { NativeChatTimelineRightSlot } from '@/components/native-chat/messages/events/native-chat-timeline-row'
import { MessageRow } from '@/components/native-chat/messages/rows/NativeChatMessageRow'
import { NativeChatWorkersContext } from '@/components/native-chat/native-chat-workers-context'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'
import { NOTIFICATION_CARD_STACK_BOTTOM } from '@/lib/notifications/notification-card-stack-height'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { mascotAvatar } from '#shared/bot-avatar'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { projectStructuredAgentStartItem } from '#shared/native-chat/transcript/messages/structured-agent-start-projection'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'

const HEADING_ID = 'bot-work-intro-heading'
const DISPATCH = 'example'

const WORKERS: readonly OrchestrationSessionWorker[] = [
  {
    dispatchId: DISPATCH,
    taskId: DISPATCH,
    runId: DISPATCH,
    title: '',
    agent: 'claude',
    state: 'working',
    activity: 'working',
    liveness: 'live',
    host: 'local',
    worktreeId: null,
    paneKey: null,
    chatSessionId: null,
    startedAt: 0,
    settledAt: null
  }
]
const ignore = (): void => {}

/** A chat's own rows with example words: a request, the worker it started and a question. */
function ChatPicture(): React.JSX.Element {
  const t = useTranslate()
  const style = useNativeChatAppearanceStyle(useAppStoreKey('settings'))
  const asked: NativeChatMessage = {
    id: 'asked',
    role: 'user',
    source: 'transcript',
    timestamp: null,
    blocks: [{ type: 'text', text: t('bots.workIntro.exampleRequest', 'Fix the login bug') }]
  }
  const started = projectStructuredAgentStartItem({
    itemId: 'started',
    revision: 1,
    sequence: 1,
    observedAt: 0,
    body: {
      kind: 'agent-start',
      dispatchId: DISPATCH,
      task: t('bots.workIntro.exampleTask', 'Find and fix the cause'),
      worker: {
        party: { address: `dispatch:${DISPATCH}`, terminalHandle: null, orcaSessionId: null },
        name: t('bots.workIntro.exampleWorker', 'Login fix'),
        agent: 'claude'
      }
    }
  })
  return (
    <NativeChatWorkersContext.Provider value={WORKERS}>
      <div
        aria-hidden="true"
        inert
        // The narrow card keeps a wide chat's one-line rows.
        className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} border-b border-(--notice-border) bg-chat-pane px-[18px] pt-6 pb-5 text-chat-foreground [&_[class*='agent-row']]:[container-type:normal]`}
        style={style}
      >
        <div className="h-[58px] [&>*]:pt-0!">
          <MessageRow message={asked} expandSignal={false} onScrollMessageToTop={ignore} />
        </div>
        {started ? (
          <MessageRow message={started} expandSignal={false} onScrollMessageToTop={ignore} />
        ) : null}
        <div className="relative pt-1.5">
          <NativeChatBotNeedsYouCards
            items={[
              { uid: 'question', question: t('bots.workIntro.exampleQuestion', 'Drop Node 18?') }
            ]}
          />
          {/* Its row shows the arrow only where it can open the item. */}
          <span className="absolute inset-y-0 right-1.5 flex items-center pt-1.5">
            <NativeChatTimelineRightSlot kind="open" revealOnHover={false} />
          </span>
        </div>
      </div>
    </NativeChatWorkersContext.Provider>
  )
}

/** Tells who already used worker agents or Needs you that both are now theirs to change. */
export function BotWorkIntroCard({
  onOpenSettings,
  onKeep
}: {
  onOpenSettings: () => void
  onKeep: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const keep = t('bots.workIntro.keep', 'Keep as is')
  return (
    <div
      data-paints-over-native-views=""
      style={{ bottom: NOTIFICATION_CARD_STACK_BOTTOM }}
      className="fixed left-3 z-50 w-[22.25rem] max-w-[calc(100vw-1.5rem)] animate-in fade-in-0 motion-safe:slide-in-from-bottom-3"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onKeep()
        }
      }}
    >
      <Card
        size="notice"
        role="complementary"
        aria-labelledby={HEADING_ID}
        className="relative overflow-visible"
      >
        <NoticeCloseButton label={keep} onClick={onKeep} />
        <div className="overflow-hidden rounded-t-xl">
          <ChatPicture />
        </div>
        <div className="px-[18px] pt-3 pb-4">
          <div className="mb-2.5 flex items-center gap-2.5 text-[13px] font-medium">
            <CarriedBotAvatar name="" avatar={mascotAvatar('A1')} />
            {t('bots.section.title', 'Bots')}
          </div>
          <h2 id={HEADING_ID} className="text-[16px] leading-snug font-semibold tracking-[-0.02em]">
            {t('bots.workIntro.title', 'Worker agents and task tracking are now optional')}
          </h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-(--notice-description)">
            {t(
              'bots.workIntro.body',
              'Your bots can also do the work themselves, and keep tasks and questions only in the chat.'
            )}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" size="sm-notice" onClick={onOpenSettings}>
              {t('bots.workIntro.openSettings', 'Open settings')}
            </Button>
            <Button size="sm-notice" onClick={onKeep}>
              {keep}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
