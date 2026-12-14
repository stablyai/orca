// `orca feishu post @owner`: a bot's own proactive message to its paired owner's Feishu/Lark DM.
import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { TEXT_FILE } from './slack'

const AS_BOT =
  "Run it from a bot's chat or one of its automation runs; it acts as that bot's own Feishu / Lark app."
const OWNER_ONLY =
  "Only the bot's paired owner is a destination: a member's DM or a group is refused, and nothing leaves Orca unless this bot is connected to Feishu / Lark with an owner paired."

export const FEISHU_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['feishu', 'post'],
    summary: "Post a message in this bot's paired owner's Feishu / Lark DM",
    usage: 'orca feishu post @owner (<text> | --text-file <path|->) [--app <app id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref', 'text', 'text-file', 'app'],
    positionalArgs: ['ref', 'text'],
    notes: [
      AS_BOT,
      OWNER_ONLY,
      'The message posts as a Card 2.0 like the replies there; a long one becomes a summary card plus a reply.md file.',
      'The owner’s reply continues the same Orca chat when this DM already has one; in Orca, `orca automations create --results-to feishu` sends a run’s final message here instead.',
      'With several Feishu / Lark apps bound, this uses the bot’s preferred one (Settings, Bots, Connectors); --app names another app for one post (as `orca bot connectors` shows them), and choosing none stops with a refusal instead of guessing.',
      TEXT_FILE
    ]
  }
]
