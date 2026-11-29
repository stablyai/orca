// Slack's page already open (or its link copied) for this bot and workspace in this open of the
// dialog: the flow mounts anew when it comes back from the pill, and must not open Slack again.
import { useCallback } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { openBotHostPageOrSay } from '@/lib/bot-host-page'
import { slackReturnUrl } from '@/lib/bot-slack-state'
import type { BotSlackSetupStep, SlackSetupLink } from './slack-setup-step'

export type OpenedSlackPage = { returnUrl: string | null; link: SlackSetupLink }

export const openedSlackPages = new Map<string, OpenedSlackPage>()

export const openedKey = (bot: BotRef, teamId: string): string => `${botRefKey(bot)}\0${teamId}`

export function useOpenedSlackPage(
  bot: BotRef,
  setWaiting: (step: Extract<BotSlackSetupStep, { kind: 'waiting' }>) => void,
  onStepAside?: () => void
): {
  wait: (teamId: string, link: SlackSetupLink, copied: boolean) => void
  openOnHost: (teamId: string, link: SlackSetupLink) => boolean
} {
  const wait = useCallback(
    (teamId: string, link: SlackSetupLink, copied: boolean) => {
      const opened = { returnUrl: slackReturnUrl(link.authorizeUrl), link }
      openedSlackPages.set(openedKey(bot, teamId), opened)
      setWaiting({ kind: 'waiting', teamId, ...opened, copied })
    },
    [bot, setWaiting]
  )
  const openOnHost = useCallback(
    (teamId: string, link: SlackSetupLink): boolean => {
      const opened = openBotHostPageOrSay(bot.hostId, link.authorizeUrl, { bot, local: 'system' })
      if (opened === 'unrouted') {
        return false
      }
      wait(teamId, link, false)
      if (opened === 'orca-browser') {
        onStepAside?.()
      }
      return true
    },
    [bot, wait, onStepAside]
  )
  return { wait, openOnHost }
}

/** A new open of the dialog is a fresh attempt, which opens Slack's page again. */
export function forgetOpenedSlackPages(bot: BotRef): void {
  const prefix = `${botRefKey(bot)}\0`
  for (const key of openedSlackPages.keys()) {
    if (key.startsWith(prefix)) {
      openedSlackPages.delete(key)
    }
  }
}
