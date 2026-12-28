import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { toClaudeTrustKey } from '../configuration/claude-folder-trust-file'
import { claudeUserPromptServers } from './claude-user-mcp-prompts'

it('only admits enabled user HTTP targets and never carries executable config into the probe', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'claude-prompts-')))
  const cwd = join(root, 'app')
  try {
    await mkdir(join(root, '.git'))
    await mkdir(cwd)
    const target = { type: 'http', url: 'https://example.org/mcp' }
    const headers = { example: 'fixed' }
    const oauth = { clientId: 'fixture', callbackPort: 10001 }
    const key = toClaudeTrustKey(root, process.platform === 'win32' ? 'win32' : 'posix')
    const config = {
      mcpServers: {
        team: { ...target, headers, oauth, command: 'ignored' },
        insecure: { type: 'http', url: 'http://example.org/mcp', headers },
        dynamic: { ...target, headers: { example: '${VALUE}' } },
        indirect: { ...target, oauth: { clientId: '${CLIENT}' } },
        local: { command: 'ignored' },
        helper: { ...target, headersHelper: 'ignored' },
        disabled: target,
        shadowed: target,
        expired: target,
        signedIn: target
      },
      projects: { [key]: { disabledMcpServers: ['disabled'] } }
    }
    await writeFile(join(cwd, '.claude.json'), JSON.stringify(config))
    // Claude may be stopped while it swaps a single-use refresh token, which loses that login.
    const login = { serverUrl: target.url, accessToken: 'a', refreshToken: 'r' }
    await writeFile(
      join(cwd, '.credentials.json'),
      JSON.stringify({
        mcpOAuth: {
          expired: { ...login, serverName: 'expired', expiresAt: 1 },
          signedIn: { ...login, serverName: 'signedIn', expiresAt: Number.MAX_SAFE_INTEGER }
        }
      })
    )
    await writeFile(
      join(cwd, '.mcp.json'),
      JSON.stringify({ mcpServers: { shadowed: target, project: target } })
    )
    expect(await claudeUserPromptServers(cwd, { CLAUDE_CONFIG_DIR: cwd })).toEqual({
      team: {
        type: 'http',
        url: 'https://example.org/mcp',
        headers: { example: 'fixed' },
        oauth: { clientId: 'fixture', callbackPort: 10001 }
      },
      signedIn: target
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
