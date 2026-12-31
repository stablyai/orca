import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AuthMethod } from '../generated/acp-protocol.generated'
import { isolateDeepSeekProbeArgs, normalizeAcpProbeAuthMethods } from './acp-registry-probe'

const { createAcpAgentConnection } = vi.hoisted(() => ({ createAcpAgentConnection: vi.fn() }))
vi.mock('../process/acp-agent-connection', () => ({ createAcpAgentConnection }))

describe('normalizeAcpProbeAuthMethods', () => {
  it('normalizes agent, terminal, and env_var auth methods and rejects unsafe links', () => {
    const raw: AuthMethod[] = [
      { id: 'oauth', name: 'OAuth Sign In', description: 'Sign in in browser' },
      Object.assign(
        { id: 'cli-login', name: 'Terminal Login' },
        { type: 'terminal', args: ['--login', 'work profile'] }
      ),
      Object.assign(
        { id: 'api-key', name: 'API Key' },
        {
          type: 'env_var',
          vars: [{ name: 'MISTRAL_API_KEY' }, { name: '  ' }],
          link: 'https://console.mistral.ai/api-keys'
        }
      ),
      Object.assign(
        { id: 'bad-link', name: 'Bad Link' },
        { type: 'env_var', vars: [{ name: 'TOKEN' }], link: 'javascript:alert(1)' }
      )
    ]

    expect(
      normalizeAcpProbeAuthMethods(raw, { command: '/usr/local/bin/vibe-acp', args: ['acp'] })
    ).toEqual([
      {
        id: 'oauth',
        name: 'OAuth Sign In',
        description: 'Sign in in browser',
        type: 'agent'
      },
      {
        id: 'cli-login',
        name: 'Terminal Login',
        type: 'terminal',
        command: "/usr/local/bin/vibe-acp acp --login 'work profile'"
      },
      {
        id: 'api-key',
        name: 'API Key',
        type: 'env_var',
        envVarNames: ['MISTRAL_API_KEY'],
        link: 'https://console.mistral.ai/api-keys'
      },
      {
        id: 'bad-link',
        name: 'Bad Link',
        type: 'env_var',
        envVarNames: ['TOKEN']
      }
    ])
  })
})

describe('isolateDeepSeekProbeArgs', () => {
  it('adds a temporary --patch config for dsh ACP profiles and leaves other commands unchanged', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-dsh-probe-test-'))
    try {
      const other = await isolateDeepSeekProbeArgs('vibe-acp', ['acp'], tempDir)
      expect(other).toEqual({ args: ['acp'], isolated: false })

      const dsh = await isolateDeepSeekProbeArgs(
        '/opt/bin/dsh',
        ['--profile', 'acp', '--', '--verbose'],
        tempDir
      )
      expect(dsh.isolated).toBe(true)
      expect(dsh.args[0]).toBe('--profile')
      expect(dsh.args[1]).toBe('acp')
      expect(dsh.args[2]).toBe('--patch')
      expect(dsh.args.slice(4)).toEqual(['--', '--verbose'])

      const patchJson = JSON.parse(await readFile(dsh.args[3]!, 'utf8'))
      expect(patchJson).toEqual([
        { id: 'session-persistence-jsonl', config: { root: join(tempDir, 'sessions') } },
        { id: 'session-projection-cache', disabled: true }
      ])
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})

describe('probeCustomAcpAgent', () => {
  it('identifies the client during initialize', async () => {
    const initialize = vi.fn().mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: {},
      authMethods: []
    })
    createAcpAgentConnection.mockReturnValue({
      initialize,
      subscribe: () => () => undefined,
      close: vi.fn().mockResolvedValue(undefined)
    })

    const { probeCustomAcpAgent } = await import('./acp-registry-probe')
    await probeCustomAcpAgent({ command: process.execPath, args: [] })

    expect(createAcpAgentConnection).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        clientInfo: { name: 'orca', version: '1' }
      })
    )
    expect(initialize).toHaveBeenCalledOnce()
  })
})
