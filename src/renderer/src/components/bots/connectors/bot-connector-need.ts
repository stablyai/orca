import type { Translate } from '@/i18n/use-translate'
import type { BotConnectorEntry } from './bot-connector-entries'
import { botToolSignInLine } from '../tools/bot-tool-sign-in-action'
import { botToolSignInFace } from '#shared/bots/tools/bot-tool-sign-in-face'

/** What is wrong with a connector, in the words its own row in Connectors uses. */
export function connectorNeed(entry: BotConnectorEntry, t: Translate): string {
  switch (entry.kind) {
    case 'app': {
      const { tool, problem } = entry
      return tool.keyMissing
        ? t('bots.toolApp.keyMissing', 'Saved key is missing')
        : (botToolSignInLine(botToolSignInFace(tool, problem, false, undefined), t) ??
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
    default:
      return entry.need ?? t('bots.toolApp.needsSignIn', 'Needs sign-in')
  }
}
