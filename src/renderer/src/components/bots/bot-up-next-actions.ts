// Start, Dismiss and Look now for a bot's Up next, through its host.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../shared/bot-types'
import { BOTS_DISABLED_CODE } from '../../../../shared/bots-switch'
import { SUGGESTION_NOT_SENT } from '../../../../shared/bots/bot-look-around'

/** The host's refusal code, from a runtime error's message. */
function refusalCode(error: unknown): string {
  return error instanceof Error ? error.message : ''
}

function lookNowRefusalText(code: string): string {
  if (code.includes('look_now_running')) {
    return translate('bots.upNext.lookNowRunning', 'Already looking around.')
  }
  if (code.includes('look_now_paused')) {
    return translate('bots.upNext.lookNowPaused', 'Turn the bot on to look around.')
  }
  return translate('bots.upNext.lookNowFailed', 'Could not start a look. Try again.')
}

function startRefusalText(bot: Bot, error: unknown): string {
  const code = refusalCode(error)
  if (code.includes(SUGGESTION_NOT_SENT)) {
    return translate(
      'bots.upNext.startNotSent',
      'Could not send it to {{bot}}’s Chat. Try again.',
      {
        bot: bot.name
      }
    )
  }
  if (code.includes('already_started')) {
    return translate('bots.upNext.startAlready', 'That suggestion was already started.')
  }
  if (/not_found|no_longer_listed|already_dismissed/.test(code)) {
    return translate('bots.upNext.startFailed', 'That suggestion is no longer listed.')
  }
  // Bots off or blocked by the team: the host's own words say where to turn them on.
  if (error instanceof RuntimeRpcCallError && error.code === BOTS_DISABLED_CODE) {
    return error.message
  }
  return translate('bots.upNext.startError', 'Could not start that suggestion. Try again.')
}

/** Starts in flight, so a second click cannot start one twice. */
const starting = new Set<string>()

/** Sends the suggestion's request to the bot's Home chat, queued behind a running turn as a message
 *  typed then would be, and opens Home. An older host, or an idle item's manual step, hands the ask
 *  back for Home's message box instead; if Home cannot take it, the toast offers it to copy. A send
 *  the Chat did not take leaves the suggestion listed, to Start again. */
export async function startSuggestion(bot: Bot, suggestionId: string): Promise<void> {
  const key = `${botRefKey(bot)}\u0000${suggestionId}`
  if (starting.has(key)) {
    return
  }
  starting.add(key)
  try {
    const { ask, sent } = await callBotRpc<{ ask: string; sent?: true }>(
      bot,
      'bots.suggestions.start',
      { botId: bot.id, suggestionId, send: true }
    )
    if (!(await openBotHomeTab(bot, sent ? undefined : { draft: ask })) && !sent) {
      toast.error(
        translate('bots.upNext.draftFailed', 'Could not open {{bot}}’s Home. Copy the request.', {
          bot: bot.name
        }),
        {
          action: {
            label: translate('menu.copy', 'Copy'),
            onClick: () => void window.api.ui.writeClipboardText(ask)
          }
        }
      )
    }
  } catch (error) {
    console.error('Failed to start a suggestion:', error)
    toast.error(startRefusalText(bot, error))
  } finally {
    starting.delete(key)
  }
}

export async function dismissSuggestion(bot: Bot, suggestionId: string): Promise<void> {
  try {
    await callBotRpc(bot, 'bots.suggestions.dismiss', {
      botId: bot.id,
      suggestionId
    })
  } catch (error) {
    console.error('Failed to dismiss a suggestion:', error)
  }
}

/** False when the host would not start one; it says why. */
export async function lookNow(bot: Bot): Promise<boolean> {
  try {
    await callBotRpc(bot, 'bots.lookAround.lookNow', { botId: bot.id })
    return true
  } catch (error) {
    toast.message(lookNowRefusalText(refusalCode(error)))
    return false
  }
}
