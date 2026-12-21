import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const BOT_NOTES = ['A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.']

/** How a bot's chats end: closing one, and the bot's own auto-close and idle-shutdown settings. */
export const BOT_CHAT_LIFECYCLE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chat', 'close'],
    summary:
      "Close one of a bot's chats: stop its agent, hide it from the list, and refuse mail to it; its transcript stays",
    usage: 'orca bot chat close <chat-id> [--bot <name>] [--force] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'force'],
    positionalArgs: ['chat'],
    booleanFlags: ['force'],
    notes: [
      ...BOT_NOTES,
      "Takes the id `orca bot chats` prints (the chat: prefix is fine). The chat's record and transcript are kept, so a retro can still read its tokens, and `orca bot chats --all` still lists it as closed. Mail to it is refused afterwards.",
      "Refuses the bot's Home Chat, the chat you run it from, and a chat with a turn running; --force closes a running one anyway.",
      'Look-around runs cannot close chats.'
    ],
    examples: ['orca bot chat close chat:orca_session_id:2f9e... --bot ranger']
  },
  {
    path: ['bot', 'chat-policy', 'set'],
    summary: "Change when a bot's chats close by themselves and when an idle chat's agent stops",
    usage:
      'orca bot chat-policy set [--bot <name>] [--auto-close on-item-done|off] [--idle-shutdown <minutes|off|default>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'auto-close', 'idle-shutdown'],
    notes: [
      ...BOT_NOTES,
      '--auto-close on-item-done (the default) closes a chat when its items are all done or cancelled, or when it reports its work finished; off turns those item and report closes off, but a background chat quiet for seven days is still closed; otherwise a chat stays open until `orca bot chat close`.',
      "--idle-shutdown stops a chat's agent after that many idle minutes (the chat stays, and mail to it starts the agent again); off never stops it, default follows the host's Settings (30 minutes). A chat with an open item, a pending question, queued messages or a running turn is never stopped.",
      "Run it from the bot's chat when its owner asks; --bot names another bot."
    ],
    examples: ['orca bot chat-policy set --auto-close off --idle-shutdown 10']
  }
]
