import type { CommandSpec } from '../discovery/command-spec'
import { buildChatAppCommandSpecs } from '../chat-apps/chat-app-spec'

const AS_BOT =
  "Run it from a bot's chat or one of its automation runs; it acts in Discord servers and DMs connected to that bot."
const PLACE =
  'A place or message is a Discord ref (discord:<guildId>:<channelId>[:<threadId>][:<messageId>], or discord:discord.com:<dmChannelId>[::<messageId>]) or a Discord message/channel link.'

export const DISCORD_COMMAND_SPECS: CommandSpec[] = buildChatAppCommandSpecs({
  source: 'discord',
  command: 'discord',
  verbs: {
    read: {
      summary: 'Read recent messages in a Discord channel, thread, or DM, oldest first',
      usage:
        'orca discord read <place> [--limit <n>] [--before <ref>] [--download <file id> [--out <path>]] [--json]',
      extraFlags: ['download', 'out'],
      notes: [
        AS_BOT,
        PLACE,
        '--limit is 1 to 100 (default 20). When older messages remain, the output ends with the --before ref that reads them.',
        'A message lists its files by id; `read <message> --download <id>` saves one to --out, or under its own name here (numbered when taken); open the path it prints.'
      ]
    }
  }
})
