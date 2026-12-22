import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  claudeOwnServerNames,
  readClaudeInheritedTools,
  readClaudeMirror
} from './bot-tools-claude'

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

describe('Claude project MCP lookup across normalized path keys', () => {
  let root: string
  let configDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bot-tools-claude-projects-'))
    configDir = join(root, 'config')
    mkdirSync(configDir)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('matches trailing-slash and Windows separator/case project keys in claudeOwnServerNames', async () => {
    writeFileSync(
      join(configDir, '.claude.json'),
      JSON.stringify({
        projects: {
          [`${root}/`]: {
            mcpServers: {
              localDocs: { type: 'http', url: 'https://docs.example/mcp' }
            }
          },
          'c:\\Users\\Dev\\Project': {
            mcpServers: {
              winLocal: { command: 'win-mcp' }
            }
          }
        }
      })
    )

    expect(await claudeOwnServerNames(configDir, root)).toEqual(['localDocs'])
    expect(await claudeOwnServerNames(configDir, 'C:/Users/dev/project')).toEqual(['winLocal'])
  })

  it('matches normalized-equivalent project keys in readClaudeMirror', async () => {
    const server = { type: 'http', url: 'https://mcp.linear.app/mcp' }
    writeFileSync(
      join(configDir, '.claude.json'),
      JSON.stringify({
        projects: {
          [`${root}/`]: { mcpServers: { linear: server } },
          'c:\\Users\\Dev\\Sign-In': { mcpServers: { linear: server } }
        }
      })
    )

    expect(await readClaudeMirror(configDir, root)).toEqual({ linear: server })
    expect(await readClaudeMirror(configDir, 'C:/Users/dev/sign-in')).toEqual({ linear: server })
  })
})
