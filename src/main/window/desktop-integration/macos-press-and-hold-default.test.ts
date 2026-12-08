import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  interpretPressAndHoldValue,
  resolveSettableOrcaDomain
} from './macos-press-and-hold-default'

const result = (code: number | null, stdout = '', timedOut = false) => ({
  code,
  signal: null,
  stdout,
  stderr: '',
  timedOut
})

describe('interpretPressAndHoldValue', () => {
  it('maps defaults output to a mode and refuses to guess on failures', () => {
    expect(interpretPressAndHoldValue(result(0, '1\n'))).toBe('accent-menu')
    expect(interpretPressAndHoldValue(result(0, '0\n'))).toBe('repeat')
    expect(interpretPressAndHoldValue(result(1))).toBe('repeat')
    expect(interpretPressAndHoldValue(result(0, 'garbage'))).toBeNull()
    expect(interpretPressAndHoldValue(result(0, '1', true))).toBeNull()
    expect(interpretPressAndHoldValue(result(2))).toBeNull()
  })
})

describe('resolveSettableOrcaDomain', () => {
  const appWithBundleId = (bundleId: string): string => {
    const contents = join(mkdtempSync(join(tmpdir(), 'orca-press-and-hold-')), 'Contents')
    mkdirSync(join(contents, 'MacOS'), { recursive: true })
    writeFileSync(
      join(contents, 'Info.plist'),
      `<plist><dict><key>CFBundleIdentifier</key>\n<string>${bundleId}</string></dict></plist>`
    )
    return join(contents, 'MacOS', 'Orca')
  }

  it('allows writes only to Orca bundle domains on macOS', async () => {
    expect(await resolveSettableOrcaDomain('darwin', appWithBundleId('com.stablyai.orca'))).toBe(
      'com.stablyai.orca'
    )
    expect(
      await resolveSettableOrcaDomain('darwin', appWithBundleId('com.github.Electron'))
    ).toBeNull()
    expect(
      await resolveSettableOrcaDomain('darwin', appWithBundleId('com.stablyai.orcax'))
    ).toBeNull()
    expect(
      await resolveSettableOrcaDomain('linux', appWithBundleId('com.stablyai.orca'))
    ).toBeNull()
    expect(await resolveSettableOrcaDomain('darwin', '/nonexistent/Contents/MacOS/Orca')).toBeNull()
  })
})
