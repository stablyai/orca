// Ctrl-\ then q detaches; Ctrl-\ twice sends one Ctrl-\. Ctrl-\ is rarely bound and, unlike Ctrl-A/Ctrl-B, no shell or multiplexer leans on it.
const PREFIX = '\u001c'
// The attached program's keyboard modes reach this terminal too: kitty CSI-u and xterm modifyOtherKeys re-encode Ctrl-\.
const PREFIX_ENCODINGS = [PREFIX, '\u001b[92;5u', '\u001b[27;5;92~'] as const

export type DetachScan = { forward: string; detach: boolean }

export class DetachKeyScanner {
  private armed = false

  scan(text: string): DetachScan {
    let forward = ''
    let index = 0
    while (index < text.length) {
      const prefix = PREFIX_ENCODINGS.find((encoding) => text.startsWith(encoding, index))
      if (this.armed) {
        this.armed = false
        if (text[index] === 'q' || text[index] === 'Q') {
          return { forward, detach: true }
        }
        forward += PREFIX
        if (prefix) {
          index += prefix.length
          continue
        }
      } else if (prefix) {
        this.armed = true
        index += prefix.length
        continue
      }
      forward += text[index]
      index += 1
    }
    return { forward, detach: false }
  }
}
