import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeReadOnlyOptions } from './claude-structured-read-only-options'
import {
  claudeManagedMcpFile,
  claudeManagedMcpPresent
} from './configuration/claude-managed-settings-file'

describe('reply-only Claude options', () => {
  // Claude exits with "You cannot use --strict-mcp-config when an enterprise MCP config is present".
  it('asks for strict MCP only when no enterprise managed-mcp.json exists', () => {
    const plain = claudeReadOnlyOptions('reply-only')
    expect(plain.strictMcpConfig).toBe(true)
    expect(plain.disallowedTools).not.toContain('mcp__*')

    const managed = claudeReadOnlyOptions('reply-only', { managedMcp: true })
    expect(managed).not.toHaveProperty('strictMcpConfig')
    expect(managed.disallowedTools).toContain('mcp__*')
    expect(managed.tools).toEqual([])
    expect(managed.settings).toEqual({ disableAllHooks: true })
  })

  it('leaves look-around without strict MCP either way', () => {
    for (const managedMcp of [false, true]) {
      const options = claudeReadOnlyOptions('look-around', { managedMcp })
      expect(options).not.toHaveProperty('strictMcpConfig')
      expect(options.disallowedTools).not.toContain('mcp__*')
    }
  })
})

describe('claudeManagedMcpFile', () => {
  it.each([
    ['linux', '/etc/claude-code'],
    ['darwin', '/Library/Application Support/ClaudeCode']
  ] as const)('reads the %s managed folder', (platform, folder) => {
    expect(claudeManagedMcpFile({}, platform)).toBe(join(folder, 'managed-mcp.json'))
  })

  it('follows PROGRAMFILES on Windows', () => {
    expect(claudeManagedMcpFile({}, 'win32')).toBe(
      join('C:\\Program Files', 'ClaudeCode', 'managed-mcp.json')
    )
    expect(claudeManagedMcpFile({ PROGRAMFILES: 'D:\\Apps' }, 'win32')).toBe(
      join('D:\\Apps', 'ClaudeCode', 'managed-mcp.json')
    )
  })

  it('stays in the system folder when managed settings are overridden', () => {
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: '/opt/policy/managed-settings.json' }
    expect(claudeManagedMcpFile(env, 'linux')).toBe(join('/etc/claude-code', 'managed-mcp.json'))
  })
})

describe('claudeManagedMcpPresent', () => {
  let dir: string | undefined
  afterEach(async () => {
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports whether the file exists', async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-managed-mcp-'))
    const file = join(dir, 'managed-mcp.json')
    expect(await claudeManagedMcpPresent(file)).toBe(false)
    await writeFile(file, '{"mcpServers":{}}')
    expect(await claudeManagedMcpPresent(file)).toBe(true)
  })
})
