import type { CommandSpec } from '../discovery/command-spec'
import {
  buildChatAppCommandSpecs,
  CHAT_TEXT_FILE_NOTE,
  CHAT_WOKEN_NOTE
} from '../chat-apps/chat-app-spec'

const AS_BOT =
  "Run it from a bot's chat or one of its automation runs; it acts in the teams that bot is in."
const CHANNEL =
  'A channel is its link ("Get link to channel" in Teams), its id (19:…@thread.tacv2) or a ref (teams:<company>:<channel>)'

// Out of `orca --help` while Teams is switched on per account only (CHAT_APPS.teams.byAccount).
export const TEAMS_COMMAND_SPECS: CommandSpec[] = buildChatAppCommandSpecs({
  source: 'teams',
  command: 'teams',
  verbs: {
    find: {
      summary: 'List Microsoft Teams channels by name or link',
      usage: 'orca teams find <name|link> [--json]',
      notes: [
        AS_BOT,
        'Takes the whole name. Only standard channels of the teams the bot is in are found: by link or id, and for your owner also by name, in teams your owner is in.',
        'Never picks one for you; pass the ref you mean to the next command.'
      ]
    },
    read: {
      summary: 'Read recent messages in a Microsoft Teams channel or thread, oldest first',
      usage:
        'orca teams read <place> [--limit <n>] [--before <ref>] [--download <file id> [--out <path>]] [--json]',
      extraFlags: ['download', 'out'],
      notes: [
        AS_BOT,
        `${CHANNEL}. The ref of a post reads its thread. Direct messages and group chats can't be read back.`,
        '--limit is 1 to 100 (default 20). When older messages remain, the output ends with the --before ref that reads them.',
        'Only pictures and files of the message that woke you can be saved: it comes with the whole command. Teams gives bots files only in direct messages, and Orca can open one for an hour. --out names the file; else it goes under its own name here (numbered when taken). Open the path it prints.'
      ]
    },
    post: {
      summary: 'Post a new message in a Microsoft Teams channel as this bot',
      usage:
        'orca teams post <channel> (<text> | --text-file <path|->) [--json]\n       orca teams post <channel> [<text> | --text-file <path|->] --card-file <path|-> [--json]',
      extraFlags: ['card-file'],
      notes: [
        AS_BOT,
        `${CHANNEL}, never its name. A private channel must have the bot in it.`,
        'Replies under the post reach the bot.',
        '--card-file <path|-> posts a JSON card (- reads stdin); in the thread that woke you use `orca bot reply --card-file`. It is the same card as in Slack: `orca skills get orca-cli --reference slack-cards` has its format. Teams draws an area chart as lines, and shows only PNG, JPEG or GIF pictures up to 1 MB and 1024 x 1024, at an address that does not redirect.',
        `It takes no files; link to them instead. ${CHAT_WOKEN_NOTE} That one sends pictures with --file: PNG, JPEG or GIF, up to 1 MB and 1024 x 1024. In a direct message it offers any other file up to 30 MB, which goes once the person accepts.`,
        CHAT_TEXT_FILE_NOTE
      ]
    },
    react: {
      summary: 'Add or remove an emoji reaction in the Microsoft Teams thread that woke this bot',
      usage: 'orca teams react <message> <emoji> [--remove] [--json]',
      notes: [
        "Run it from the bot's chat that the thread woke; messages anywhere else are refused.",
        'A message is a ref that `orca teams read` prints. For the message that woke you, `orca bot reply --react` needs no ref.',
        'The emoji is a common one (👍 🎉) or its :shortcode:; a refusal lists the ones Teams takes. Orca manages 👀 there.'
      ]
    }
  }
}).map((spec) => ({ ...spec, hidden: true }))
