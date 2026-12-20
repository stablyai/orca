const ARABIC_SCRIPT_LETTER = /(?=\p{Letter})\p{Script=Arabic}/u
const LATIN_LETTER = /\p{Script=Latin}/u
const QUOTED_SPAN = /«[^»\n]*»|“[^”\n]*”|"[^"\n]*"/gu

/** A right-to-left letter counts unless it is only quoted inside an otherwise English sentence. */
export function hasProseLetter(text: string, letter: RegExp): boolean {
  if (!letter.test(text)) {
    return false
  }
  const outside = text.replace(QUOTED_SPAN, ' ')
  return letter.test(outside) || !LATIN_LETTER.test(outside)
}

export function proseDirection(text: string): 'rtl' | 'auto' {
  return hasProseLetter(text, ARABIC_SCRIPT_LETTER) ? 'rtl' : 'auto'
}

export function proseDirectionProps(text: string): {
  dir: 'rtl' | 'auto'
  style: { unicodeBidi: 'isolate' | 'plaintext' }
} {
  const dir = proseDirection(text)
  return { dir, style: { unicodeBidi: dir === 'rtl' ? 'isolate' : 'plaintext' } }
}
