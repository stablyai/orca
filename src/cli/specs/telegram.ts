import type { CommandSpec } from '../discovery/command-spec'
import {
  buildChatAppCommandSpecs,
  CHAT_TEXT_FILE_NOTE,
  CHAT_WOKEN_NOTE
} from '../chat-apps/chat-app-spec'

const AS_BOT =
  "Run it from a bot's chat or one of its automation runs; it acts as that bot's own Telegram bot locally on this host."
const PLACE =
  'A place or message is `owner`, a person by exact @username/name/id, or a ref from `orca telegram find` or `post` (telegram:<botId>:<chatId>[:<threadId>][:<messageId>]). A group takes its ref or id, not its name.'

export const TELEGRAM_COMMAND_SPECS: CommandSpec[] = buildChatAppCommandSpecs({
  source: 'telegram',
  command: 'telegram',
  verbs: {
    find: {
      summary: 'List reachable Telegram people and groups matching an optional query',
      usage: 'orca telegram find [<name|@username|id>] [--workspace <ref>] [--json]',
      notes: [AS_BOT, 'Lists reachable people and groups on Who can ask.', 'Pass --workspace with a ref from `orca bot connectors` when the bot has more than one Telegram bot.']
    },
    read: {
      summary: 'Download a file from a Telegram message Orca listed',
      usage: 'orca telegram read <message> --download <file id> [--out <path>] [--json]',
      extraFlags: ['download', 'out'],
      notes: [AS_BOT, 'Pass a Telegram message ref from a file line in the request or earlier context.', 'Telegram has no chat history API; `read` only supports `--download <file id>` for listed files still in memory.', 'Saves one file (up to 20 MB) to --out, or under its own name here (numbered when taken).']
    },
    post: {
      summary: 'Post a message in Telegram to the owner, an allowed person or a group you are both in as this bot',
      usage: 'orca telegram post <place|owner|@person> (<text> | --text-file <path|->) [--json]',
      notes: [AS_BOT, PLACE, `A message ref replies to that message. ${CHAT_WOKEN_NOTE}`, 'Prints the message ref so you can reply under your post.', 'Text is Markdown, up to 4096 characters.', CHAT_TEXT_FILE_NOTE]
    },
    attach: {
      summary: 'Attach a file in Telegram to the owner or an allowed person or group as this bot, with an optional comment',
      usage: 'orca telegram attach <place|owner|@person> --file <path> [--text <comment> | --text-file <path|->] [--json]',
      notes: [AS_BOT, PLACE, 'Telegram supports files up to 20 MB. Use --text or --text-file for an optional Markdown comment.']
    }
  }
})
