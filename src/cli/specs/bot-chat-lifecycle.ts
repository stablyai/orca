import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const BOT_NOTES = ['A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.']

/** How a bot's chats end on their own: the bot's auto-close and idle-shutdown settings. */
export const BOT_CHAT_LIFECYCLE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chat-policy', 'set'],
    summary: "Change when a bot's chats close by themselves and when an idle chat's agent stops",
    usage:
      'orca bot chat-policy set [--bot <name>] [--auto-close on-item-done|off] [--idle-shutdown <minutes|off|default>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'auto-close', 'idle-shutdown'],
    notes: [
      ...BOT_NOTES,
      '--auto-close on-item-done (the default) closes a chat when its items are all done or cancelled, or when it reports its work finished; off turns those item and report closes off, but a background chat quiet for seven days is still closed; otherwise a chat stays open until `orca bot chats close`.',
      "--idle-shutdown stops a chat's agent after that many idle minutes (the chat stays, and mail to it starts the agent again); off never stops it, default follows the host's Settings (30 minutes). A chat with an open item, a pending question, queued messages or a running turn is never stopped.",
      "Run it from the bot's chat when its owner asks; --bot names another bot."
    ],
    examples: ['orca bot chat-policy set --auto-close off --idle-shutdown 10']
  }
]
