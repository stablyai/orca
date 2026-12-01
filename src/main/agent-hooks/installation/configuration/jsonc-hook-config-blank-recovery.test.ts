import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readDevinHooksConfig,
  readDevinHooksSource,
  serializeDevinHooksConfig
} from '../../../devin/hook-config-json'
import { readMuseSettingsSource, serializeMuseSettings } from '../../../muse/hook-config-json'
import { readZCodeConfigSource, serializeZCodeConfig } from '../../../zcode/hook-config-json'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function writeTempFile(name: string, content: Buffer | string): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-blank-hook-config-'))
  tempDirs.push(dir)
  const filePath = join(dir, name)
  writeFileSync(filePath, content)
  return filePath
}

describe('crash-blank JSONC hook config recovery', () => {
  it('recovers NUL-only and whitespace-only Devin, ZCode, and Muse configs while still refusing corrupt content', () => {
    for (const blank of [Buffer.alloc(1866), '   \r\n\t ']) {
      const devinPath = writeTempFile('config.json', blank)
      expect(readDevinHooksConfig(devinPath)).toEqual({})
      const devinSource = readDevinHooksSource(devinPath)
      expect(devinSource).toEqual({ text: null, config: {} })
      expect(
        JSON.parse(serializeDevinHooksConfig(devinSource!.text, { hooks: { Stop: [] } }))
      ).toEqual({ hooks: { Stop: [] } })

      const zcodePath = writeTempFile('setting.json', blank)
      const zcodeSource = readZCodeConfigSource(zcodePath)
      expect(zcodeSource).toEqual({ text: '', config: {} })
      expect(
        JSON.parse(serializeZCodeConfig(zcodeSource!.text, { hooks: { enabled: true } }))
      ).toEqual({ hooks: { enabled: true } })

      const musePath = writeTempFile('settings.json', blank)
      const museSource = readMuseSettingsSource(musePath)
      expect(museSource).toEqual({ text: null, config: {} })
      expect(JSON.parse(serializeMuseSettings(museSource!.text, '/tmp/hooks.json'))).toMatchObject({
        schema_version: 1,
        managed_hooks_path: '/tmp/hooks.json'
      })
    }

    const corruptPath = writeTempFile('corrupt.json', '{not valid json')
    expect(readDevinHooksConfig(corruptPath)).toBeNull()
    expect(readDevinHooksSource(corruptPath)).toBeNull()
    expect(readZCodeConfigSource(corruptPath)).toBeNull()
    expect(readMuseSettingsSource(corruptPath)).toBeNull()
  })
})
