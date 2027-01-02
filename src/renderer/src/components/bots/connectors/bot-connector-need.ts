import { useSyncExternalStore } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import {
  botToolSignInFailure,
  started,
  startedKey
} from '@/lib/bots/settings/bot-tool-sign-in-state'
import { subscribe } from '@/lib/bots/settings/bot-tools-revision'
import type { BotConnectorEntry } from './bot-connector-entries'
import { botToolSignInLine } from '../tools/bot-tool-sign-in-action'
import { botToolHostName } from '../tools/bot-tool-host-sign-in'
import { botToolSignInFace } from '#shared/bots/tools/bot-tool-sign-in-face'
import { botToolProblemOwnWords, botToolProblemText } from '#shared/bot-tools'

/** What is wrong with a connector, in the words its own row in Connectors uses. */
export function connectorNeed(
  entry: BotConnectorEntry,
  t: Translate,
  /** An app's sign-in from this window: whether it runs, and why the last one failed. */
  signIn: { active: boolean; failure: string | undefined; hostName: string | null }
): string {
  switch (entry.kind) {
    case 'app': {
      const { tool, problem } = entry
      const face = botToolSignInFace(tool, problem, signIn.active, signIn.failure)
      return tool.keyMissing
        ? t('bots.toolApp.keyMissing', 'Saved key is missing')
        : (botToolSignInLine(face, t, signIn.hostName) ??
            (botToolProblemOwnWords(problem) ? botToolProblemText(problem, t) : undefined) ??
            t('bots.toolApp.wontStart', 'Won’t start'))
    }
    case 'composio':
    case 'composio-problem':
      return entry.problem === 'key'
        ? t('bots.composio.keyRejected', 'Key not accepted')
        : entry.problem === 'unread'
          ? t('bots.composio.signInsUnreadShort', 'Couldn’t read sign-ins')
          : t('bots.toolApp.signInAgain', 'Sign in again')
    case 'imessage':
      return entry.imessage.status === 'permission'
        ? t('bots.imessage.needsPermission', 'Needs permission')
        : t('bots.imessage.signedOut', 'Signed out')
    case 'slack':
    case 'linear':
    case 'discord':
    case 'teams':
    case 'telegram':
    case 'lark':
    case 'plugin':
    case 'github':
    case 'google':
    case 'webhooks':
      return entry.need ?? t('bots.toolApp.needsSignIn', 'Needs sign-in')
  }
}

/** `connectorNeed`, following an app's sign-in from this window as its row in Connectors does. */
export function useConnectorNeed(bot: BotRef, entry: BotConnectorEntry): string {
  const t = useTranslate()
  const name = entry.kind === 'app' ? entry.tool.name : null
  const active = useSyncExternalStore(
    subscribe,
    () => name !== null && started.has(startedKey(bot, name))
  )
  const failure = useSyncExternalStore(subscribe, () =>
    name === null ? undefined : botToolSignInFailure(bot, name)?.code
  )
  const hostName = useSyncExternalStore(subscribe, () => botToolHostName(bot.hostId))
  return connectorNeed(entry, t, { active, failure, hostName })
}
