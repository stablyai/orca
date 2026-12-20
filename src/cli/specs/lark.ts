import type { CommandSpec } from '../discovery/command-spec'
import {
  buildChatAppCommandSpecs,
  CHAT_TEXT_FILE_NOTE,
  CHAT_WOKEN_NOTE
} from '../chat-apps/chat-app-spec'

const AS_BOT =
  "Run it from a bot's chat or one of its automation runs; it acts as that bot's own Feishu / Lark app locally on this host."
const PLACE =
  'A place or message is a ref from `orca lark find` or `read` (lark:<appId>:<chatId>[:<threadId>][:<messageId>]) or an exact group/@person name.'
const TO_PERSON =
  'Pass a person ref from `orca lark find @name` (lark:<appId>:user:<openId>) to DM them directly.'
const OWN_ONLY =
  "Feishu / Lark only allows this on messages this bot posted itself; anyone else's message is refused."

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
    check: {
      summary: 'Check whether this bot is in a Feishu / Lark group and can read its history',
      usage: 'orca lark check <place> [--json]',
      notes: [
        AS_BOT,
        PLACE,
        'Feishu / Lark bots cannot self-join groups; someone in the group must add the bot.'
      ]
    },
    read: {
      summary: 'Read recent messages in a Feishu / Lark group chat or thread, oldest first',
      usage: 'orca lark read <place> [--limit <n>] [--before <token>] [--json]',
      notes: [
        AS_BOT,
        PLACE,
        '--limit is 1 to 50 (default 20). When older messages remain, the output ends with the --before token that reads them.',
        'Reading group chat history requires admin approval for the im:message.group_msg permission in Feishu / Lark.'
      ]
    },
    post: {
      summary: 'Post a message in a Feishu / Lark group, thread, or DM as this bot',
      usage: 'orca lark post <place|@person> (<text> | --text-file <path|->) [--json]',
      notes: [
        AS_BOT,
        PLACE,
        TO_PERSON,
        `A message ref replies to that message (in thread where the group allows it). ${CHAT_WOKEN_NOTE}`,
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
        'Accepts common Unicode emojis (👍 ✅ 🎉), :shortcodes: (:thumbsup:), or Feishu reaction names (THUMBSUP, OnIt).',
        'In the Feishu / Lark conversation that woke you, `orca bot reply --react` needs no ref.'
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
  }
})
