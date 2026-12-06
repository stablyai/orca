import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeOwnServerNames, readClaudeInheritedTools } from './bot-tools-claude'

describe('Claude config files saved with a UTF-8 BOM', () => {
  let root: string
  let configDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bot-tools-claude-'))
    configDir = join(root, 'config')
    mkdirSync(configDir)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('reads user servers and enabled plugins', async () => {
    writeFileSync(
      join(configDir, '.claude.json'),
      `\uFEFF${JSON.stringify({ mcpServers: { linear: { type: 'http', url: 'https://x' } } })}`
    )
    writeFileSync(
      join(configDir, 'settings.json'),
      `\uFEFF${JSON.stringify({ enabledPlugins: { 'review@market': true } })}`
    )

    expect(await readClaudeInheritedTools(configDir)).toEqual([
      { name: 'linear' },
      { name: 'review', plugin: true }
    ])
  })

  it("reads a folder's .mcp.json servers", async () => {
    writeFileSync(
      join(root, '.mcp.json'),
      `\uFEFF${JSON.stringify({ mcpServers: { docs: { command: 'docs-mcp' } } })}`
    )

    expect(await claudeOwnServerNames(configDir, root)).toEqual(['docs'])
  })
})
