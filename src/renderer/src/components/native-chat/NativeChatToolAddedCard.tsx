import { useCardBot } from '@/lib/bot-catalog'
import { Wrench } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botToolSubtitle, botToolTitle } from '../../../../shared/bots/bot-tool-labels'
import { findBotOwnTool } from '../../../../shared/bot-tools'
import { BotToolFinishSignIn } from '@/components/bots/BotToolFinishSignIn'
import { ConnectorPageBrowserPicker } from '@/components/bots/ConnectorPageBrowserPicker'
import { botToolErrorMessage, removeBotTool } from '@/components/bots/bot-tools-client'
import { useBotToolSignInAction } from '@/components/bots/bot-tool-sign-in-action'
import { useBotTools } from '@/components/bots/bot-tool-checks'
import {
  BOT_TOOL_ADDED_CARD_COPY,
  botToolAddedCardView,
  type BotToolAddedCardSay
} from '../../../../shared/bots/bot-tool-added-card-view'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'
import {
  NATIVE_CHAT_INLINE_NAME,
  NATIVE_CHAT_ROW_SHARE
} from './messages/events/native-chat-inline-chip'
import { useNativeChatViewGuard } from './pane/ownership/native-chat-view-memory'

type ToolAdded = NonNullable<NativeChatMessage['toolAdded']>

const COPY = BOT_TOOL_ADDED_CARD_COPY
const PIECES: Record<keyof typeof COPY, (t: Translate) => string> = {
  added: (t) => t('components.native-chat.toolAdded.added', COPY.added),
  removed: (t) => t('components.native-chat.toolAdded.removed', COPY.removed),
  remove: (t) => t('components.native-chat.toolAdded.remove', COPY.remove)
}
function sayWith(t: Translate): BotToolAddedCardSay {
  return (id) => PIECES[id](t)
}

/** A tool this chat's bot gave itself, as a status row: its sign-in while it needs one, and Remove. */
export function NativeChatToolAddedCard({
  added,
  timestamp
}: {
  added: ToolAdded
  timestamp: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const say = sayWith(t)
  const { botId, tool } = added
  const { bot: cardBot, ref: bot } = useCardBot(botId)
  const { view } = useBotTools(bot)
  // Kept with the chat tab: a card released mid-request returns still busy.
  const [busy, setBusy] = useNativeChatViewGuard(`bot-tool-added:${botId}:${tool.name}`, false)
  const own = view.status === 'ready' && 'own' in view.tools ? view.tools.own : null
  // The tool as the host has it now, even renamed by its sign-in; never another tool.
  const live = own ? findBotOwnTool(own, tool) : undefined
  const name = live?.name ?? tool.name
  const agent = view.status === 'ready' ? view.tools.agent : cardBot?.agent
  const signIn = useBotToolSignInAction(
    { ...bot, agent },
    live ?? tool,
    view.status === 'ready' ? view.problems[name] : undefined
  )
  const run = (action: () => Promise<void>) => {
    setBusy(true)
    void action()
      .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
      .finally(() => setBusy(false))
  }
  const { lead, after, present } = botToolAddedCardView(
    own === null ? null : live !== undefined,
    botToolSubtitle(tool),
    signIn.line,
    say
  )
  const title = botToolTitle(name)
  const actionClass =
    'rounded-sm text-xs font-medium text-chat-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50'
  return (
    <div>
      <NativeChatEventRow
        icon={<Wrench aria-hidden className="size-3.5" />}
        timestamp={timestamp}
        action={
          present ? (
            <span className="flex items-center gap-2">
              {signIn.action ? (
                signIn.action.choices ? (
                  <ConnectorPageBrowserPicker
                    bot={bot}
                    service={title}
                    label={signIn.action.label}
                    choices={signIn.action.choices}
                    onChoose={signIn.action.run}
                    size="xs"
                    className="w-auto"
                    disabled={busy || signIn.action.busy}
                  />
                ) : (
                  <button
                    type="button"
                    className={actionClass}
                    disabled={busy || signIn.action.busy}
                    onClick={() => signIn.action?.run()}
                  >
                    {signIn.action.label}
                  </button>
                )
              ) : null}
              <button
                type="button"
                className={actionClass}
                disabled={busy}
                onClick={() => run(() => removeBotTool(bot, name, live?.id ?? tool.id))}
              >
                {say('remove')}
              </button>
            </span>
          ) : null
        }
      >
        <span className="shrink-0">{lead}</span>
        <span className={NATIVE_CHAT_INLINE_NAME} title={title}>
          {title}
        </span>
        {after.length > 0 ? (
          <span className={NATIVE_CHAT_ROW_SHARE} title={after.join(' · ')}>
            {after.map((part) => `· ${part}`).join(' ')}
          </span>
        ) : null}
      </NativeChatEventRow>
      {present && signIn.pasteBack ? (
        <div className="ml-5">
          <BotToolFinishSignIn bot={bot} name={name} toolId={live?.id ?? tool.id} openAgain />
        </div>
      ) : null}
    </div>
  )
}
