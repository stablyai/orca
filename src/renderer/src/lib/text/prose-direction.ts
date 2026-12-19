const ARABIC_SCRIPT_LETTER = /(?=\p{Letter})\p{Script=Arabic}/u

export function proseDirection(text: string): 'rtl' | 'auto' {
  return ARABIC_SCRIPT_LETTER.test(text) ? 'rtl' : 'auto'
}

export function proseDirectionProps(text: string): {
  dir: 'rtl' | 'auto'
  style: { unicodeBidi: 'isolate' | 'plaintext' }
} {
  const dir = proseDirection(text)
  return { dir, style: { unicodeBidi: dir === 'rtl' ? 'isolate' : 'plaintext' } }
}
