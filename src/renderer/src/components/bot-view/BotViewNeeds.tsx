// What a bot waits on its owner for, one card each: the question or approval a chat waits on (read as
// its tab would, without marking it seen), a worker's ask, a sign-in, an access request, a paired
// computer's ask, and its Needs you items. Each opens where it is answered.
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { openBotHomeTab } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { BotSessionActivityRow } from '../../../../shared/bots/bot-activity-model'
import { agentSessionPromptQuestions } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { approvalDetailPreview } from '../../../../shared/agent-session/requests/prompts/agent-session-approval-detail-preview'
import { botActivityRowTitle } from '../bots/bot-activity-row-title'
import { openBotAutomation } from '../bots/bot-automation-open'
import { openBotSession } from '../bots/bot-session-open'
import { botWorkerRowOpener } from '../bots/bot-worker-open'
import { openBotHomePanelFromSidebar } from '../bots/BotRow'
import { useBotSessionPrompt } from '../bots/use-bot-session-prompt'
import type { BotNeedView } from '../bots/use-bot-now'
import { BotViewBranch, BotViewCard } from './BotViewCard'
import { BotViewItemNeedCards, type BotViewItems } from './BotViewItems'
import { useBotViewSessionOpener } from './bot-view-selection'

function firstLine(text: string): string {
  return text.split('\n')[0] ?? ''
}

/** A chat's question or approval, as its prompt says it. */
function PromptNeedCard({
  bot,
  sessionId,
  place,
  onOpen
}: {
  bot: Bot
  sessionId: string
  place: string
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { prompt } = useBotSessionPrompt(bot, sessionId)
  const open = t('components.botView.open', 'Open')
  // On the Bots page the question opens on its right; the panel's Open in bot goes to the chat.
  const chats = useBotViewSessionOpener(bot)
  const show = chats.open(sessionId, place, onOpen)
  const selected = chats.selected(sessionId)
  if (prompt?.body.kind === 'approval') {
    const { body } = prompt
    return (
      <BotViewCard
        tone="needs"
        label={t('components.botView.approval', 'Approval')}
        title={body.displayName ?? body.title}
        detail={body.detail ? firstLine(approvalDetailPreview(body.detail)) : null}
        meta={<span className="truncate">{place}</span>}
        openLabel={open}
        onOpen={show}
        selected={selected}
      />
    )
  }
  const question =
    prompt?.body.kind === 'question' ? agentSessionPromptQuestions(prompt.body)[0] : undefined
  return (
    <BotViewCard
      tone="needs"
      label={t('components.botView.needsYou', 'Needs you')}
      title={question?.question || t('components.botView.waitingForYou', 'Waiting for you')}
      detail={question ? question.options.map((option) => option.label).join(' · ') : null}
      meta={<span className="truncate">{place}</span>}
      openLabel={open}
      onOpen={show}
      selected={selected}
    />
  )
}

function rowOpener(row: BotSessionActivityRow, bot: Bot): (() => void) | null {
  switch (row.kind) {
    case 'worker':
      return botWorkerRowOpener(row, botTarget(bot))
    case 'run':
      return () => openBotAutomation(bot.hostId, row.automationId, row.runId)
    case 'thread':
      return () => openBotSession(bot, row.sessionId)
  }
}

export type BotViewNeedChat = { sessionId: string; place: string; openInBot: () => void }

/** The chat a need waits in, when it is one: what its card opens on the page's right, and what the
 *  page's Waiting order steps through. Sign-ins, access requests and paired asks have none. */
export function botViewNeedChat(
  bot: Bot,
  need: BotNeedView,
  homeChat: string
): BotViewNeedChat | null {
  switch (need.kind) {
    case 'chat':
      return bot.chatSessionId
        ? {
            sessionId: bot.chatSessionId,
            place: homeChat,
            openInBot: () => void openBotHomeTab(bot)
          }
        : null
    case 'side-chat':
      return {
        sessionId: need.sessionId,
        place: need.title,
        openInBot: () => openBotSession(bot, need.sessionId)
      }
    case 'session': {
      const { row } = need
      // A chat worker waits in its own chat; a terminal worker has none and opens its pane.
      const sessionId = row.kind === 'worker' ? (row.worker?.chatSessionId ?? null) : row.sessionId
      if (!sessionId) {
        return null
      }
      // Open in bot goes where the row's own opener goes: a worker's tab, or the chat.
      const opener = rowOpener(row, bot)
      return {
        sessionId,
        place: botActivityRowTitle(row),
        openInBot: opener ?? (() => openBotSession(bot, sessionId))
      }
    }
    case 'connector':
    case 'access':
    case 'paired-ask':
      return null
  }
}

function NeedCard({ bot, need, t }: { bot: Bot; need: BotNeedView; t: Translate }) {
  const open = t('components.botView.open', 'Open')
  const chat = botViewNeedChat(bot, need, t('components.botView.homeChat', 'Home Chat'))
  if (chat) {
    return (
      <PromptNeedCard
        bot={bot}
        sessionId={chat.sessionId}
        place={chat.place}
        onOpen={chat.openInBot}
      />
    )
  }
  switch (need.kind) {
    case 'chat':
    case 'side-chat':
      return null
    case 'session': {
      const { row } = need
      const tool = row.kind === 'worker' ? (row.tool ?? null) : null
      const approval = row.dot === 'permission'
      return (
        <BotViewCard
          tone="needs"
          label={
            approval
              ? t('components.botView.approval', 'Approval')
              : t('components.botView.needsYou', 'Needs you')
          }
          title={botActivityRowTitle(row)}
          detail={
            approval && tool
              ? t('bots.needs.permissionTool', 'Permission · {{tool}}', { tool: tool.name })
              : t('components.botView.waitingForYou', 'Waiting for you')
          }
          meta={tool?.input ? <span className="truncate font-mono">{tool.input}</span> : null}
          openLabel={open}
          onOpen={rowOpener(row, bot) ?? undefined}
        />
      )
    }
    case 'connector':
      return (
        <BotViewCard
          tone="needs"
          label={t('components.botView.needsYou', 'Needs you')}
          title={t('components.botView.signIn', 'Sign in needed')}
          detail={t('components.botView.signInDetail', 'A connector this bot uses needs you.')}
          openLabel={open}
          onOpen={() => openBotHomePanelFromSidebar(bot, () => {})}
        />
      )
    case 'access':
      return (
        <BotViewCard
          tone="needs"
          label={t('components.botView.needsYou', 'Needs you')}
          title={t('components.botView.access', 'Access request')}
          detail={t('components.botView.accessDetail', 'Someone asked to use this bot.')}
          openLabel={open}
          onOpen={() => openBotHomePanelFromSidebar(bot, () => {})}
        />
      )
    case 'paired-ask':
      return (
        <BotViewCard
          tone="needs"
          label={t('components.botView.needsYou', 'Needs you')}
          title={
            need.card.serverName
              ? t('components.botView.pairedAskFrom', '{{server}} wants to message it', {
                  server: need.card.serverName
                })
              : t('components.botView.pairedAsk', 'A paired computer wants to message it')
          }
          openLabel={open}
          onOpen={() => openBotHomePanelFromSidebar(bot, () => {})}
        />
      )
  }
}

export function BotViewNeedCards({
  bot,
  needs,
  items,
  listedItems
}: {
  bot: Bot
  needs: readonly BotNeedView[]
  items: BotViewItems
  /** Its Needs you items as its host counts them, shown until its items read lands. */
  listedItems: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {needs.map((need) => (
        <BotViewBranch key={need.key}>
          <NeedCard bot={bot} need={need} t={t} />
        </BotViewBranch>
      ))}
      {items.landed ? (
        <BotViewItemNeedCards bot={bot} items={items.needing} />
      ) : listedItems > 0 ? (
        <BotViewBranch>
          <BotViewCard
            tone="needs"
            label={t('components.botView.needsYou', 'Needs you')}
            title={t('components.botView.items', '{{count}} items need you', {
              count: listedItems,
              defaultValue_one: '{{count}} item needs you'
            })}
            detail={t('components.botView.itemsDetail', 'Questions and decisions on its items.')}
            openLabel={t('components.botView.open', 'Open')}
            onOpen={() => openBotHomePanelFromSidebar(bot, () => {})}
          />
        </BotViewBranch>
      ) : null}
    </>
  )
}
