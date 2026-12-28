let index: Uint16Array | undefined

// Node's ICU can expose only KS X 1001 under every EUC-KR alias.
export class Windows949Decoder {
  static neededFor(label: string): boolean {
    return label === 'euc-kr' && new TextDecoder(label).decode(Uint8Array.of(0x81, 0x41)) !== '갂'
  }

  private readonly table = (index ??= buildIndex())
  private lead = 0

  decode(bytes: Uint8Array = new Uint8Array(), options?: { stream: boolean }): string {
    const output = Buffer.allocUnsafe(bytes.length * 2)
    let length = 0
    let lead = this.lead
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]
      if (!lead && byte >= 0x80) {
        lead = byte
        continue
      }
      const code = lead ? this.table[(lead << 8) | byte] : byte
      lead = 0
      if (!code) {
        throw new TypeError('Invalid Windows-949 text')
      }
      length = output.writeUInt16LE(code, length)
    }
    this.lead = lead
    if (lead && !options?.stream) {
      throw new TypeError('Incomplete Windows-949 character')
    }
    return output.toString('utf16le', 0, length)
  }
}

function buildIndex(): Uint16Array {
  const table = new Uint16Array(0x10000)
  const decoder = new TextDecoder('euc-kr')
  const row = new Uint8Array(94 * 2)
  for (let lead = 0xa1; lead <= 0xfd; lead++) {
    if (lead === 0xc9) {
      continue // ICU's private-use rows C9 and FE aren't in the EUC-KR index.
    }
    for (let i = 0; i < 94; i++) {
      row[i * 2] = lead
      row[i * 2 + 1] = 0xa1 + i
    }
    const text = decoder.decode(row)
    if (text.length !== 94) {
      throw new TypeError('Unexpected EUC-KR row length')
    }
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== '\uFFFD') {
        table[(lead << 8) + 0xa1 + i] = text.charCodeAt(i)
      }
    }
  }
  // Node also lacks the euro and registered sign in row A2.
  table[0xa2e6] = 0x20ac
  table[0xa2e7] = 0x00ae
  return addHangul(table)
}

// Windows adds the missing Hangul syllables in Unicode order (https://encoding.spec.whatwg.org/#index-euc-kr).
function addHangul(table: Uint16Array): Uint16Array {
  const base = new Set(table.subarray(0xb0a1, 0xc8ff))
  let syllable = 0xac00
  for (let lead = 0x81; lead <= 0xc6; lead++) {
    // Trails are A-Z, a-z and 81-FE until the KS rows start at A1. The final pair is C652.
    const last = lead < 0xa1 ? 0xfe : lead < 0xc6 ? 0xa0 : 0x52
    for (let trail = 0x41; trail <= last; trail++) {
      if ((trail > 0x5a && trail < 0x61) || (trail > 0x7a && trail < 0x81)) {
        continue
      }
      while (base.has(syllable)) {
        syllable++
      }
      table[(lead << 8) | trail] = syllable++
    }
  }
  if (syllable !== 0xd7a4) {
    throw new TypeError('Incomplete KS X 1001 Hangul set')
  }
  return table
}
