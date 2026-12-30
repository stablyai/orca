import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseJsonc } from '#shared/jsonc/jsonc'
import { afterEach, describe, expect, it } from 'vitest'
import { markCopilotFolderTrusted } from './agent-trust-presets'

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

describe('markCopilotFolderTrusted', () => {
  it.skipIf(process.platform === 'win32')(
    'writes through a linked config.json, keeps the link and makes its target owner-only',
    () => {
      const home = makeTempDir('orca-copilot-trust-home-')
      const workspace = makeTempDir('orca-copilot-trust-ws-')
      const configPath = join(home, '.copilot', 'config.json')
      const linkedFile = join(home, 'copilot-config.json')
      mkdirSync(join(home, '.copilot'))
      writeFileSync(linkedFile, '{}', { mode: 0o644 })
      symlinkSync(linkedFile, configPath)

      markCopilotFolderTrusted(workspace, home)

      expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
      expect(JSON.parse(readFileSync(linkedFile, 'utf-8'))).toEqual({
        trustedFolders: [realpathSync(workspace)]
      })
      expect(statSync(linkedFile).mode & 0o777).toBe(0o600)
    }
  )

  it('appends to JSONC config.json while preserving Copilot header comments and 0600 mode', () => {
    const home = makeTempDir('orca-copilot-trust-home-')
    const workspace = makeTempDir('orca-copilot-trust-ws-')
    const configDir = join(home, '.copilot')
    const configPath = join(configDir, 'config.json')
    mkdirSync(configDir, { recursive: true })
    const initial = [
      '// User settings belong in settings.json.',
      '// This file is managed automatically.',
      '{',
      '  "lastLoggedInUser": {',
      '    "host": "https://github.com",',
      '    "login": "octocat"',
      '  },',
      '  "trustedFolders": [',
      '    "/existing/repo"',
      '  ]',
      '}',
      ''
    ].join('\n')
    writeFileSync(configPath, initial, { mode: 0o600 })

    markCopilotFolderTrusted(workspace, home)

    const updated = readFileSync(configPath, 'utf-8')
    expect(
      updated.startsWith(
        '// User settings belong in settings.json.\n// This file is managed automatically.\n'
      )
    ).toBe(true)
    expect(parseJsonc(updated)).toEqual({
      lastLoggedInUser: { host: 'https://github.com', login: 'octocat' },
      trustedFolders: ['/existing/repo', realpathSync.native(workspace)]
    })
    if (process.platform !== 'win32') {
      expect(statSync(configPath).mode & 0o777).toBe(0o600)
    }
  })

  it('uses absolute COPILOT_HOME, creates absent config with 0600, and leaves malformed or non-object files untouched', () => {
    const home = makeTempDir('orca-copilot-trust-home-')
    const copilotHome = join(makeTempDir('orca-copilot-trust-override-'), 'nested')
    const workspace = makeTempDir('orca-copilot-trust-ws-')
    const configPath = join(copilotHome, 'config.json')

    markCopilotFolderTrusted(workspace, home, { COPILOT_HOME: copilotHome })
    expect(parseJsonc(readFileSync(configPath, 'utf-8'))).toEqual({
      trustedFolders: [realpathSync.native(workspace)]
    })
    if (process.platform !== 'win32') {
      expect(statSync(configPath).mode & 0o777).toBe(0o600)
    }

    writeFileSync(configPath, '[\n  "not-an-object"\n]\n')
    markCopilotFolderTrusted(workspace, home, { COPILOT_HOME: copilotHome })
    expect(readFileSync(configPath, 'utf-8')).toBe('[\n  "not-an-object"\n]\n')

    writeFileSync(configPath, '{ "trustedFolders": [\n')
    markCopilotFolderTrusted(workspace, home, { COPILOT_HOME: copilotHome })
    expect(readFileSync(configPath, 'utf-8')).toBe('{ "trustedFolders": [\n')

    const crlfHeader = '// User settings belong in settings.json.\r\n{}\r\n'
    writeFileSync(configPath, crlfHeader)
    markCopilotFolderTrusted(workspace, home, { COPILOT_HOME: copilotHome })
    const updated = readFileSync(configPath, 'utf-8')
    expect(updated.startsWith('// User settings belong in settings.json.\r\n')).toBe(true)
    expect(parseJsonc(updated)).toEqual({
      trustedFolders: [realpathSync.native(workspace)]
    })
  })
})
