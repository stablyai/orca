import { deflateSync, strToU8 } from 'fflate'
import { polyphonic } from 'pinyin-pro'

let encoded

// The phone downloads the whole page. Keep only the toneless readings the picker uses.
export function mobileWebMentionPinyin() {
  if (!encoded) {
    const pages = []
    for (let point = 0; point <= 0x10ffff; point++) {
      const char = String.fromCodePoint(point)
      if (!/\p{Script=Han}/u.test(char)) {
        continue
      }
      const [readings] = polyphonic(char, { type: 'array', toneType: 'none', v: true })
      if (readings[0] !== char) {
        const page = (pages[point >>> 10] ??= [])
        page[point & 0x3ff] = readings.join(' ')
      }
    }
    encoded = pages
      .map((page) => Buffer.from(deflateSync(strToU8(page.join('|')))).toString('base64'))
      .join('.')
  }
  return encoded
}
