import { describe, expect, it } from 'vitest'
import { classifyLinkedFile } from './launchable-file-type'

describe('classifyLinkedFile Windows denylist', () => {
  it('blocks Windows launchable/NTLM-leaking extensions instead of returning open', () => {
    const zipHead = new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    const textHead = new TextEncoder().encode('[Theme]\nDisplayName=Test\n')

    for (const ext of ['pyz', 'pyzw', 'themepack', 'deskthemepack', 'msu']) {
      const action = classifyLinkedFile(
        {
          names: [`C:\\repo\\payload.${ext}`],
          isFile: true,
          isDirectory: false,
          mode: 0o644,
          head: zipHead
        },
        'win32',
        '.COM;.EXE;.BAT;.CMD'
      )
      expect(action, `.${ext} should not open`).toBe('reveal')
    }

    const themeAction = classifyLinkedFile(
      {
        names: ['C:\\repo\\evil.theme'],
        isFile: true,
        isDirectory: false,
        mode: 0o644,
        head: textHead
      },
      'win32',
      '.COM;.EXE;.BAT;.CMD'
    )
    expect(themeAction).toBe('view-as-text')
  })

  it('still opens benign document types on win32', () => {
    const action = classifyLinkedFile(
      {
        names: ['C:\\repo\\notes.pdf'],
        isFile: true,
        isDirectory: false,
        mode: 0o644,
        head: new TextEncoder().encode('%PDF-1.7')
      },
      'win32',
      '.COM;.EXE;.BAT;.CMD'
    )
    expect(action).toBe('open')
  })
})
