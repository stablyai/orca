// The chat pill always shows avatar + name (no tooltip needed); header containers at most 260 CSS px wide hide it entirely.
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { type BotAvatarPose, hasAvatarVariants } from '#shared/bot-avatar'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotOnHost } from '@/lib/bot-hosts'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { BotAvatar } from '../avatars/BotAvatar'
import './bot-home-banner.css'

/** The chat is on its bot’s page, so this opens that bot’s Activity panel. */
function openBotActivityPanel(): void {
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-activity')
  setRightSidebarOpen(true)
}

// No "done": this chat is on screen, so its finish is already seen.
function panePose(state: AgentStatusEntry['state'] | undefined): BotAvatarPose | null {
  return state === 'working'
    ? 'working'
    : state === 'blocked' || state === 'waiting'
      ? 'needsYou'
      : null
}

/** `note`, muted after the name: whose agent it is (a teammate's) or whose Home (the owner on a
 *  teammate's). A shared agent has no Activity panel here, so its pill opens nothing. */
export function BotHomeBanner({
  bot,
  sessionId,
  note,
  opensPage = true
}: {
  bot: Pick<Bot, 'id' | 'name' | 'avatar' | 'paused'> & BotOnHost
  sessionId: string
  note?: string
  opensPage?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const pane = hasAvatarVariants(bot.avatar) && !bot.paused ? chatPaneKey(sessionId) : null
  const pose = useAppStoreKeyWhen<'agentStatusByPaneKey', BotAvatarPose | null>(
    pane !== null,
    'agentStatusByPaneKey',
    (statuses) => panePose(pane === null ? undefined : statuses.get(pane)?.state),
    null
  )
  const content = (
    <>
      <BotAvatar bot={bot} pose={pose} className="rounded-full text-3xs" />
      <span data-bot-home-banner-name="">{bot.name}</span>
      {note ? (
        <span data-bot-home-banner-note="" className="shrink-0 font-normal text-muted-foreground">
          {note}
        </span>
      ) : null}
    </>
  )
  if (!opensPage) {
    return <div data-bot-home-banner="">{content}</div>
  }
  return (
    <button
      type="button"
      data-bot-home-banner=""
      aria-label={t('bots.tabs.homeBanner', "Open {{name}}'s page", { name: bot.name })}
      onClick={(event) => {
        event.stopPropagation()
        openBotActivityPanel()
      }}
    >
      {content}
    </button>
  )
}
