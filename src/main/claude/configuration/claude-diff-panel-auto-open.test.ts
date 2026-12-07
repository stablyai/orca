import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CLAUDE_DIFF_PANEL_FIRST_VERSION,
  claudeDiffPanelMayAutoOpen
} from './claude-diff-panel-auto-open'

let configDir: string

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'orca-claude-diff-panel-'))
})

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true })
})

describe('claudeDiffPanelMayAutoOpen', () => {
  it('honors a BOM-prefixed settings.json that turns the fullscreen renderer off', async () => {
    // Windows editors can save UTF-8 with a BOM, and Claude Code still applies the file.
    writeFileSync(join(configDir, 'settings.json'), `\uFEFF${JSON.stringify({ tui: 'default' })}`)

    const mayAutoOpen = await claudeDiffPanelMayAutoOpen({
      configDirEnv: configDir,
      version: CLAUDE_DIFF_PANEL_FIRST_VERSION,
      cols: 200,
      home: configDir
    })

    expect(mayAutoOpen).toBe(false)
  })
})
