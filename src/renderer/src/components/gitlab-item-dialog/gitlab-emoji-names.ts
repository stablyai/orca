const SKIN_TONES = [
  ['light', '\u{1F3FB}'],
  ['medium_light', '\u{1F3FC}'],
  ['medium', '\u{1F3FD}'],
  ['medium_dark', '\u{1F3FE}'],
  ['dark', '\u{1F3FF}']
] as const

/** A mark after a name stands for its five skin-tone names, in one of GitLab's two spellings. */
export const SKIN_TONE_NAMES = {
  '*': (name: string, tone: number) => `${name}_${SKIN_TONES[tone][0]}_skin_tone`,
  '~': (name: string, tone: number) => `${name}_tone${tone + 1}`
} as const

/** The tone goes on the first person in the glyph, in place of its emoji-style selector. */
export function skinToneEmoji(emoji: string, tone: number): string {
  return emoji.replace(/^(\p{Extended_Pictographic})\uFE0F?/u, `$1${SKIN_TONES[tone][1]}`)
}

/** Expands the generated data (each emoji with its space-separated names) into name -> emoji. */
export function decodeGitLabEmojiNames(
  data: Readonly<Record<string, string>>
): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  for (const [emoji, list] of Object.entries(data)) {
    for (const entry of list.split(' ')) {
      const name = entry.replace(/[*~]+$/, '')
      names.set(name, emoji)
      const marks = entry.slice(name.length)
      for (const [mark, toneName] of Object.entries(SKIN_TONE_NAMES)) {
        if (!marks.includes(mark)) {
          continue
        }
        for (let tone = 0; tone < SKIN_TONES.length; tone++) {
          names.set(toneName(name, tone), skinToneEmoji(emoji, tone))
        }
      }
    }
  }
  return names
}
