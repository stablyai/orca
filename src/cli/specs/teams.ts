import type { CommandSpec } from '../discovery/command-spec'
import {
  buildChatAppCommandSpecs,
  CHAT_TEXT_FILE_NOTE,
  CHAT_WOKEN_NOTE
} from '../chat-apps/chat-app-spec'

// Out of `orca --help` while Teams is switched on per account only (CHAT_APPS.teams.byAccount).
export const TEAMS_COMMAND_SPECS: CommandSpec[] = buildChatAppCommandSpecs({
  source: 'teams',
  command: 'teams',
  verbs: {
    post: {
      summary: 'Post a new message in a Microsoft Teams channel as this bot',
      usage: 'orca teams post <channel> (<text> | --text-file <path|->) [--json]',
      notes: [
        "Run it from a bot's chat or one of its automation runs; it acts in the teams that bot is in.",
        'A channel is its link ("Get link to channel" in Teams), its id (19:…@thread.tacv2) or a ref (teams:<company>:<channel>), never its name. A private channel must have the bot in it.',
        'Replies under the post reach the bot.',
        `It takes no files; link to them instead. ${CHAT_WOKEN_NOTE}`,
        CHAT_TEXT_FILE_NOTE
      ]
    }
  }
}).map((spec) => ({ ...spec, hidden: true }))
