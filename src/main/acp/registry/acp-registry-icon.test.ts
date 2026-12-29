import { describe, expect, it } from 'vitest'
import { encodeSafeRegistrySvgDataUrl } from './acp-registry-icon'

describe('encodeSafeRegistrySvgDataUrl', () => {
  it('encodes clean monochrome SVGs (with optional XML prolog) into base64 data URLs', () => {
    const svg =
      '<?xml version="1.0" encoding="UTF-8"?>\n<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 2h20v20H2z"/></svg>'
    const encoded = encodeSafeRegistrySvgDataUrl(svg)
    expect(encoded?.startsWith('data:image/svg+xml;base64,')).toBe(true)
    const decoded = Buffer.from(
      encoded!.slice('data:image/svg+xml;base64,'.length),
      'base64'
    ).toString('utf8')
    expect(decoded).toBe(svg)
  })

  it('rejects non-SVG payloads, scripts, event handlers, entities, and oversized inputs', () => {
    expect(encodeSafeRegistrySvgDataUrl('<html><body>nope</body></html>')).toBeNull()
    expect(encodeSafeRegistrySvgDataUrl('<svg><script>alert(1)</script></svg>')).toBeNull()
    expect(encodeSafeRegistrySvgDataUrl('<svg onload="alert(1)"><path d="M0 0"/></svg>')).toBeNull()
    expect(
      encodeSafeRegistrySvgDataUrl('<svg><foreignObject><div>hi</div></foreignObject></svg>')
    ).toBeNull()
    expect(
      encodeSafeRegistrySvgDataUrl('<svg><a href="javascript:alert(1)"><path d="M0 0"/></a></svg>')
    ).toBeNull()
    expect(
      encodeSafeRegistrySvgDataUrl(
        '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>'
      )
    ).toBeNull()
    const oversized = `<svg>${'a'.repeat(33 * 1024)}</svg>`
    expect(encodeSafeRegistrySvgDataUrl(oversized)).toBeNull()
  })
})
