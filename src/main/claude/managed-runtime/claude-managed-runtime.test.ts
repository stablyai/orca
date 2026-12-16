import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeUpdateChannel } from './claude-managed-runtime'

describe('claudeUpdateChannel', () => {
  let configDir: string

  beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), 'claude-update-channel-'))
  })

  afterEach(() => {
    rmSync(configDir, { recursive: true, force: true })
  })

  it('reads the channel from a settings.json saved with a UTF-8 BOM', async () => {
    writeFileSync(
      join(configDir, 'settings.json'),
      `\uFEFF${JSON.stringify({ autoUpdatesChannel: 'stable' })}`
    )

    // win32 resolves managed settings under PROGRAMFILES, so the host's real file is never read.
    const env = { CLAUDE_CONFIG_DIR: configDir, PROGRAMFILES: configDir }
    expect(await claudeUpdateChannel(env, 'win32')).toBe('stable')
  })
})
