import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { markQwenWorkspaceTrusted } from './workspace-trust'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('markQwenWorkspaceTrusted', () => {
  it('keeps a UTF-8 BOM and minified single-line layout when appending a trusted directory', () => {
    const home = makeTempDir('orca-qwen-trust-bom-home-')
    const workspace = makeTempDir('orca-qwen-trust-bom-ws-')
    const configDir = join(home, '.qwen')
    const settingsPath = join(configDir, 'settings.json')
    mkdirSync(configDir, { recursive: true })
    const bom = String.fromCharCode(0xfeff)
    writeFileSync(settingsPath, `${bom}{"permissions":{"trustDirectories":["/existing"]}}`)

    markQwenWorkspaceTrusted(workspace, {}, home)

    const updated = readFileSync(settingsPath, 'utf8')
    const canonical = realpathSync.native(workspace)
    expect(updated).toBe(
      `${bom}{"permissions":{"trustDirectories":["/existing",${JSON.stringify(canonical)}]}}`
    )
    expect(JSON.parse(updated.slice(1))).toEqual({
      permissions: { trustDirectories: ['/existing', canonical] }
    })
  })
})
