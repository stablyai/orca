const TARGET = '--ref <target|ref>     owner (the default), an @username, name or chat id, or a ref'
const MESSAGE = "--ref <ref>            The message's ref, as `orca telegram post` printed it"
const TOPIC = '--topic <id>           Post in this topic of the chat'
const TEXT_FILE = '--text-file <path|->   Read the text from a file, or - for stdin'

export const TELEGRAM_FLAG_HELP: Record<string, Record<string, string>> = {
  'telegram find': { query: '--query <text>         Part of a name, an @username or a chat id' },
  'telegram check': { ref: TARGET },
  'telegram post': {
    ref: TARGET,
    text: '--text <text>          The message, as Markdown',
    'text-file': TEXT_FILE,
    file: '--file <path>          A file to send after the text; repeat for up to 10',
    topic: TOPIC
  },
  'telegram attach': {
    ref: TARGET,
    file: '--file <path>          The file to send',
    text: '--text <caption>       A caption, as Markdown',
    'text-file': TEXT_FILE,
    topic: TOPIC
  },
  'telegram react': {
    ref: MESSAGE,
    emoji: "--emoji <emoji>        One of Telegram's reaction emoji, such as 👍",
    remove: "--remove               Clear the bot's reaction"
  },
  'telegram edit': {
    ref: MESSAGE,
    text: '--text <text>          The new text, as Markdown',
    'text-file': TEXT_FILE
  },
  'telegram delete': { ref: MESSAGE },
  'telegram pin': { ref: MESSAGE, unpin: '--unpin                Unpin it instead' }
}
