import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { TEXT_FILE } from './slack'

const AS_LARK_BOT =
  "Run it from a bot's chat or one of its automation runs, or name the bot with --bot. It acts as that bot's connected Feishu / Lark app using credentials stored on this host."
const MULTI_APP =
  'If the bot has more than one Feishu / Lark app connected, pass --app-id <app-id> to choose which one.'

export const LARK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['lark', 'chats'],
    summary: 'List the Feishu / Lark chats this bot belongs to',
    usage: 'orca lark chats [--limit <n>] [--bot <name>] [--app-id <app-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'bot', 'app-id'],
    notes: [AS_LARK_BOT, MULTI_APP, '--limit is 1 to 100 (default 50).']
  },
  {
    path: ['lark', 'read'],
    summary: 'Read recent messages in a Feishu / Lark chat or thread',
    usage:
      'orca lark read <chat-or-thread-id> [--limit <n>] [--bot <name>] [--app-id <app-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target', 'limit', 'bot', 'app-id'],
    positionalArgs: ['target'],
    notes: [
      AS_LARK_BOT,
      MULTI_APP,
      'Pass a chat id (oc_...) or thread id (omt_...). --limit is 1 to 50 (default 20).'
    ]
  },
  {
    path: ['lark', 'post'],
    summary: 'Post a message to a Feishu / Lark chat, message, or thread as this bot',
    usage:
      'orca lark post <chat-or-message-or-thread-id> (<text> | --text-file <path|->) [--in-thread] [--msg-type card|text] [--bot <name>] [--app-id <app-id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'target',
      'text',
      'text-file',
      'in-thread',
      'msg-type',
      'bot',
      'app-id'
    ],
    booleanFlags: ['in-thread'],
    positionalArgs: ['target', 'text'],
    notes: [
      AS_LARK_BOT,
      MULTI_APP,
      'Pass a chat id (oc_...) to post in a chat, a message id (om_...) to reply to that message (add --in-thread for a thread reply), or a thread id (omt_...) to reply inside that thread.',
      'To answer the Feishu / Lark conversation that woke this run, use `orca bot reply` instead.',
      '--msg-type defaults to card (Card JSON 2.0, with automatic reply.md upload above 24 KB); pass --msg-type text for a plain text message.',
      TEXT_FILE
    ]
  },
  {
    path: ['lark', 'react'],
    summary: 'Add an emoji reaction to a Feishu / Lark message as this bot',
    usage: 'orca lark react <message-id> <emoji> [--bot <name>] [--app-id <app-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'message', 'emoji', 'bot', 'app-id'],
    positionalArgs: ['message', 'emoji'],
    notes: [
      AS_LARK_BOT,
      MULTI_APP,
      'Pass a message id (om_...) and a Feishu / Lark emoji type such as THUMBSUP, OK, or DONE.'
    ]
  }
]
