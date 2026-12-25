// Normalizes Unicode emojis, :shortcodes:, and raw Feishu/Lark enum names for reactions.

/** Values are `emoji_type` names from Feishu's list, which is case-sensitive: any other name is refused. */
const EMOJI_MAP: Readonly<Record<string, string>> = {
  '👍': 'THUMBSUP',
  thumbsup: 'THUMBSUP',
  '+1': 'THUMBSUP',
  '👎': 'ThumbsDown',
  thumbsdown: 'ThumbsDown',
  '-1': 'ThumbsDown',
  '✅': 'DONE',
  white_check_mark: 'DONE',
  check: 'DONE',
  done: 'DONE',
  '❤️': 'HEART',
  '❤': 'HEART',
  heart: 'HEART',
  '🎉': 'PARTY',
  tada: 'PARTY',
  party: 'PARTY',
  '👀': 'OnIt',
  eyes: 'OnIt',
  onit: 'OnIt',
  '😂': 'LAUGH',
  joy: 'LAUGH',
  laugh: 'LAUGH',
  '😄': 'SMILE',
  '😊': 'SMILE',
  smile: 'SMILE',
  '😢': 'CRY',
  cry: 'CRY',
  '🤔': 'THINKING',
  thinking: 'THINKING',
  thinking_face: 'THINKING',
  '👏': 'APPLAUSE',
  clap: 'APPLAUSE',
  applause: 'APPLAUSE',
  '🔥': 'Fire',
  fire: 'Fire',
  '👌': 'OK',
  ok_hand: 'OK',
  ok: 'OK',
  '🙏': 'THANKS',
  pray: 'THANKS',
  thanks: 'THANKS',
  '💪': 'MUSCLE',
  muscle: 'MUSCLE',
  '💯': 'Hundred',
  '100': 'Hundred',
  '➕': 'JIAYI',
  plus1: 'JIAYI'
}

const RAW_LARK_ENUM = /^[A-Za-z][A-Za-z0-9_]{0,31}$/

/** Maps a Unicode emoji, `:shortcode:`, or Feishu enum identifier to Feishu's `emoji_type`, or null if invalid. */
export function normalizeLarkEmoji(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  const direct = EMOJI_MAP[trimmed]
  if (direct) {
    return direct
  }
  const stripped = trimmed.replace(/^:+|:+$/g, '').toLowerCase()
  const mapped = EMOJI_MAP[stripped]
  if (mapped) {
    return mapped
  }
  const bare = trimmed.replace(/^:+|:+$/g, '')
  return RAW_LARK_ENUM.test(bare) ? bare : null
}
