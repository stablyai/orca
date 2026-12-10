import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeInChromeDefaultArgs } from './claude-in-chrome-default'

let configDir: string

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'orca-claude-chrome-default-'))
})

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true })
})

describe('claudeInChromeDefaultArgs', () => {
  it('reads "Enabled by default" from a config that starts with a UTF-8 BOM', async () => {
    writeFileSync(
      join(configDir, '.claude.json'),
      `\uFEFF${JSON.stringify({ claudeInChromeDefaultEnabled: true })}`
    )
    await expect(
      claudeInChromeDefaultArgs({ CLAUDE_CONFIG_DIR: configDir }, ['claude'])
    ).resolves.toEqual({ chrome: null })
  })
})
