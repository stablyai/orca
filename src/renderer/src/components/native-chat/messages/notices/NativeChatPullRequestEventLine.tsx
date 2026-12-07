import { createContext, useContext } from 'react'
import { BellOff, GitPullRequest } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import type {
  NativeChatMessage,
  NativeChatTextBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import {
  isPullRequestEventMessage,
  parsePullRequestEventItemId,
  pullRequestEventCommitUrl,
  pullRequestEventPullRequestUrl,
  pullRequestEventShortSha
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import {
  buildPrWatchSettingsPatch,
  isPrWatchWakeEnabled,
  shouldShowPrWatchUpgradeTip
} from '../../../../../../shared/settings/pr-watch-settings'
import { NATIVE_CHAT_CI_RESULT_LINES_SETTING_SECTION_ID } from '../../../settings/chat/native-chat-ci-result-lines-setting-target'
import { PrWatchUpgradeTip } from '../../../settings/chat/ChatPrWatchSetting'
import { NativeChatCardHideButton } from '../disclosure/NativeChatCardHideButton'
import { hideNativeChatCardKind } from '../disclosure/native-chat-card-kind-hidden-toast'
import { NativeChatEventRow } from '../events/NativeChatEventRow'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'

/** Inside a transcript, pins the one-time prior-Hide upgrade tip to the newest CI result row only. */
export const NativeChatPrEventTipTargetContext = createContext<string | null | undefined>(undefined)

/** Walks backwards so a chat finds its newest CI result row in O(1) typical. */
export function latestPullRequestEventMessageId(
  messages: readonly NativeChatMessage[]
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i] && isPullRequestEventMessage(messages[i]!)) {
      return messages[i]!.id
    }
  }
  return null
}

function LineLink({
  href,
  className,
  children
}: {
  href: string
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const onLinkClick = useNativeChatLinkClick()
  return (
    <a
      href={href}
      onClick={(event) => onLinkClick?.(event, href)}
      className={cn(
        'rounded-sm text-chat-foreground-faint underline-offset-2 hover:text-chat-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        className
      )}
    >
      {children}
    </a>
  )
}

/** "CI failing on orca#3 at 8d5f74b": a status row per finished CI result, hideable like the other chat cards. */
export function NativeChatPullRequestEventLine({
  block,
  messageId,
  timestamp = null
}: {
  block: NativeChatTextBlock
  messageId?: string
  timestamp?: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const prWatch = useAppStore((state) => state.settings?.prWatch)
  const tipTargetMessageId = useContext(NativeChatPrEventTipTargetContext)
  const renderUpgradeTip =
    shouldShowPrWatchUpgradeTip({ prWatch }) &&
    (tipTargetMessageId === undefined || tipTargetMessageId === messageId)
  const event = messageId ? parsePullRequestEventItemId(messageId) : null
  const failing = block.tone === 'failure'
  const hiddenMessage = t(
    'components.native-chat.ciResultLine.hidden',
    "Orca won't show CI result lines anymore"
  )
  const action = isPrWatchWakeEnabled({ prWatch }) ? (
    <span className="-my-1 flex shrink-0">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="h-6 gap-1 px-1.5 text-xs text-chat-foreground-faint hover:text-chat-foreground"
        onClick={() =>
          void hideNativeChatCardKind(
            buildPrWatchSettingsPatch(useAppStore.getState().settings?.prWatch, {
              mode: 'show',
              upgradeTipDismissed: true
            }),
            NATIVE_CHAT_CI_RESULT_LINES_SETTING_SECTION_ID,
            t('settings.prWatch.stoppedWaking', "Orca won't wake agents on PR updates anymore")
          )
        }
      >
        <BellOff aria-hidden className="size-3.5 shrink-0" />
        <span>{t('settings.prWatch.stopWaking', 'Stop waking agents on PR updates')}</span>
      </Button>
    </span>
  ) : (
    <NativeChatCardHideButton
      inline
      updates={buildPrWatchSettingsPatch(prWatch, { mode: 'off', upgradeTipDismissed: true })}
      settingSectionId={NATIVE_CHAT_CI_RESULT_LINES_SETTING_SECTION_ID}
      hiddenMessage={hiddenMessage}
      ariaLabel={t('components.native-chat.ciResultLine.hide', "Don't show CI result lines")}
    />
  )
  const row = (
    <NativeChatEventRow
      icon={<GitPullRequest aria-hidden className="size-3.5" />}
      badge={failing ? 'failed' : null}
      timestamp={timestamp}
      action={action}
    >
      {event ? (
        // Only the lead and PR name truncate, so the commit link always stays reachable.
        <span className="flex min-w-0">
          <LineLink href={pullRequestEventPullRequestUrl(event)} className="min-w-0 truncate">
            {failing
              ? t('components.native-chat.ciResultLine.failingLead', 'CI failing on')
              : t('components.native-chat.ciResultLine.greenLead', 'CI green on')}{' '}
            <span className="text-chat-foreground">{`${event.repo}#${event.number}`}</span>
          </LineLink>
          <span className="shrink-0 whitespace-pre">
            {' '}
            {t('components.native-chat.ciResultLine.at', 'at')}{' '}
            <LineLink href={pullRequestEventCommitUrl(event)}>
              {pullRequestEventShortSha(event.headSha)}
            </LineLink>
          </span>
        </span>
      ) : (
        block.text
      )}
    </NativeChatEventRow>
  )
  if (!renderUpgradeTip) {
    return row
  }
  return (
    <>
      {row}
      <PrWatchUpgradeTip
        className="mt-1.5 ml-5 bg-card px-2.5 shadow-xs"
        onTurnOff={() =>
          void hideNativeChatCardKind(
            buildPrWatchSettingsPatch(useAppStore.getState().settings?.prWatch, {
              mode: 'off',
              upgradeTipDismissed: true
            }),
            NATIVE_CHAT_CI_RESULT_LINES_SETTING_SECTION_ID,
            hiddenMessage
          )
        }
        onDismiss={() => {
          const { settings, updateSettings } = useAppStore.getState()
          void updateSettings(
            buildPrWatchSettingsPatch(settings?.prWatch, { upgradeTipDismissed: true })
          )
        }}
      />
    </>
  )
}
