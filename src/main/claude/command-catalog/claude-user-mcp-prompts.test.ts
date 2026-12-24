import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { toClaudeTrustKey } from '../configuration/claude-folder-trust-file'
import { claudeUserPromptServers } from './claude-user-mcp-prompts'

it('only admits enabled user HTTP targets and never carries executable config into the probe', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'claude-prompts-'))
  try {
    const target = { type: 'http', url: 'https://example.org/mcp' }
    const key = toClaudeTrustKey(cwd, process.platform === 'win32' ? 'win32' : 'posix')
    const config = {
      mcpServers: {
        team: { ...target, command: 'ignored' },
        local: { command: 'ignored' },
        helper: { ...target, headersHelper: 'ignored' },
        disabled: target,
        shadowed: target
      },
      projects: { [key]: { disabledMcpServers: ['disabled'] } }
    }
    await writeFile(join(cwd, '.claude.json'), JSON.stringify(config))
    await writeFile(
      join(cwd, '.mcp.json'),
      JSON.stringify({ mcpServers: { shadowed: target, project: target } })
    )
    expect(await claudeUserPromptServers(cwd, { CLAUDE_CONFIG_DIR: cwd })).toEqual({
      team: { type: 'http', url: 'https://example.org/mcp' }
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
