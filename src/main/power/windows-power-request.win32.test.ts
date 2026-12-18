import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { holdWindowsAwake } from './windows-power-request'

// Only powercfg, reading back from Windows, proves the real addon registers a request; it needs elevation, which CI has.
const describeOnWindows = process.platform === 'win32' ? describe : describe.skip

function requestSections(): Map<string, string> {
  const output = execFileSync('powercfg', ['/requests'], { encoding: 'utf8', windowsHide: true })
  const sections = new Map<string, string>()
  let current = ''
  for (const line of output.split(/\r?\n/)) {
    if (/^[A-Z]+:$/.test(line)) {
      current = line.slice(0, -1)
      sections.set(current, '')
    } else {
      sections.set(current, `${sections.get(current) ?? ''}${line}\n`)
    }
  }
  return sections
}

describeOnWindows('Windows power requests against the real addon', () => {
  it('holds a system request Windows lists until release', (context) => {
    try {
      requestSections()
    } catch (error) {
      if (process.env.CI) {
        throw error
      }
      context.skip()
    }
    const reason = `Orca power request test ${randomUUID()}`
    const release = holdWindowsAwake(reason)
    try {
      expect(release).not.toBeNull()
      expect(requestSections().get('SYSTEM')).toContain(reason)
    } finally {
      release?.()
    }
    expect([...requestSections().values()].join('')).not.toContain(reason)
  })
})
