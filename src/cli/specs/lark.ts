import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import {
  buildChatAppCommandSpecs,
  CHAT_TEXT_FILE_NOTE,
  CHAT_WOKEN_NOTE
} from '../chat-apps/chat-app-spec'

const AS_BOT =
  "Run it from a bot's chat or one of its automation runs; it acts as that bot's own Feishu / Lark app locally on this host."
const PLACE =
  'A place or message is a ref from `orca lark find` or `read` (lark:<appId>:<chatId>[:<threadId>][:<messageId>]) or an exact group/@person name.'
const READ_PLACE =
  'A place is a group chat, thread, or message ref from `orca lark find` or `read` (lark:<appId>:<chatId>[:<threadId>][:<messageId>]) or an exact group name.'
const TO_PERSON =
  'Pass a person ref from `orca lark find @name` (lark:<appId>:user:<openId>) to DM them directly.'
const OWN_ONLY =
  "Feishu / Lark only allows this on messages this bot posted itself; anyone else's message is refused."

const LARK_EXTRA_SPECS: CommandSpec[] = [
  {
    path: ['lark', 'pin'],
    summary: 'Pin a Feishu / Lark message to its chat, or unpin it, as this bot',
    usage: 'orca lark pin <message> [--remove] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref', 'remove'],
    positionalArgs: ['ref'],
    notes: [
      AS_BOT,
      'A message is a ref from `orca lark read` or `post` that ends in the message id, such as lark:cli_a1b2:oc_c3d4::om_e5f6; a group or person name is not enough.',
      'Pinning one already pinned, or unpinning one that is not, is not an error.',
      'A group can let only its owner and admins pin, and one with people from outside the company may take no pins from a bot.'
    ]
  }
]

export const LARK_COMMAND_SPECS: CommandSpec[] = buildChatAppCommandSpecs({
  source: 'lark',
  command: 'lark',
  verbs: {
    find: {
      summary: 'List Feishu / Lark group chats and known people matching a name',
      usage: 'orca lark find <name|@person> [--workspace <ref>] [--json]',
      notes: [
        AS_BOT,
        'Lists group chats the bot belongs to and known people; Feishu / Lark does not enumerate 1:1 DM chats, so use a person ref to DM them.',
        'Pass --workspace with a ref from `orca bot connectors` when the bot has more than one Feishu / Lark app.'
      ]
    },
    read: {
      summary: 'Read recent messages in a Feishu / Lark group chat or thread, oldest first',
      usage:
        'orca lark read <place> [--limit <n>] [--before <token>] [--download <file id> [--out <path>]] [--json]',
      extraFlags: ['download', 'out'],
      notes: [
        AS_BOT,
        READ_PLACE,
        '--limit is 1 to 50 (default 20). When older messages remain, the output ends with the --before token that reads them.',
        'A message lists downloadable files by id; `read <message> --download <id>` saves one (up to 20 MB) to --out, or under its own name here (numbered when taken).',
        'Reading group chat history requires admin approval for the im:message.group_msg permission in Feishu / Lark.'
      ]
    },
    post: {
      summary: 'Post a message in a Feishu / Lark group, thread, or DM as this bot',
      usage: 'orca lark post <place|@person> (<text> | --text-file <path|->) [--everyone] [--json]',
      extraFlags: ['everyone'],
      notes: [
        AS_BOT,
        PLACE,
        TO_PERSON,
        `A message ref replies to that message (in thread where the group allows it). ${CHAT_WOKEN_NOTE}`,
        'Mention a person or bot in that chat with <@OPEN_ID>, the ou_… id shown beside their name or by `orca lark find @name`. Anyone outside the chat, @all, and tags in code, `>` quotes or link text stay plain text.',
        'If the chat member list cannot be loaded after retries, the post is refused with `members_unavailable` and nothing is sent. `--json` reports `result.mentions`: rendered and degraded counts, ids, and reasons (`not_in_chat` for people outside the chat).',
        '--everyone puts @All in front and notifies the whole group: use it only when all of them need to see it. Nothing in the text does that. A group can allow it only for its owner and admins; then nothing is posted.',
        'Prints the message ref so you can reply to it, react, edit, or delete it.',
        CHAT_TEXT_FILE_NOTE
      ]
    },
    attach: {
      summary: 'Attach a file or image in a Feishu / Lark group, thread, or DM as this bot',
      usage:
        'orca lark attach <place|@person> --file <path> [--text <comment> | --text-file <path|->] [--json]',
      notes: [
        AS_BOT,
        PLACE,
        TO_PERSON,
        'Files up to 30 MB (images sent inline up to 10 MB). To attach in the chat that woke you, use `orca bot reply --file`; an attach there is refused.'
      ]
    },
    react: {
      summary: 'Add or remove an emoji reaction on a Feishu / Lark message as this bot',
      usage: 'orca lark react <message> <emoji> [--remove] [--json]',
      notes: [
        AS_BOT,
        PLACE,
        'Accepts common Unicode emojis (👍 ✅ 🎉), :shortcodes: (:thumbsup:), or Feishu reaction names (THUMBSUP, OnIt).'
      ]
    },
    edit: {
      summary: "Replace the text of one of this bot's own Feishu / Lark messages",
      usage: 'orca lark edit <message> (<text> | --text-file <path|->) [--json]',
      notes: [AS_BOT, PLACE, OWN_ONLY, CHAT_TEXT_FILE_NOTE]
    },
    delete: {
      summary: "Delete one of this bot's own Feishu / Lark messages",
      usage: 'orca lark delete <message> [--json]',
      notes: [AS_BOT, PLACE, OWN_ONLY]
    }
  },
  extraSpecs: LARK_EXTRA_SPECS,
  extraSpecsBefore: 'edit'
})
