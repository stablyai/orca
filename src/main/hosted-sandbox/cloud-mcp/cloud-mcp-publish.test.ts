import { describe, expect, it, vi } from 'vitest'
import { cloudMcpCreateInput, type LocalMcpServer } from './cloud-mcp-publish'

const KEY = 'saved-header-value-0001'
const local = (over: Partial<LocalMcpServer> = {}): LocalMcpServer => ({
  server: { name: 'linear', url: 'https://mcp.linear.app/mcp', credential: 'cred-0001abcd' },
  agentsOff: [],
  signedIn: false,
  savedHeaders: () => ({ Authorization: KEY }),
  ...over
})
const to = { owner: 'org' as const, projectId: null, sendValues: true }

describe('cloudMcpCreateInput', () => {
  it('sends saved header values only when the person agreed', () => {
    expect(cloudMcpCreateInput(local(), to)).toEqual({
      name: 'linear',
      owner: 'org',
      projectId: null,
      transport: 'http',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: KEY }
    })
    const savedHeaders = vi.fn(() => ({ Authorization: KEY }))
    expect(() =>
      cloudMcpCreateInput(local({ savedHeaders }), { ...to, sendValues: false })
    ).toThrow(expect.objectContaining({ reason: 'values_not_sent' }))
    // Refused before any value is opened.
    expect(savedHeaders).not.toHaveBeenCalled()
  })

  it('moves an address with no values, and a server Orca signs in to as its address only', () => {
    const plain = local({ server: { name: 'docs', url: 'https://docs.example.com/mcp' } })
    expect(cloudMcpCreateInput(plain, { ...to, sendValues: false })).toMatchObject({
      transport: 'http',
      url: 'https://docs.example.com/mcp'
    })
    expect(cloudMcpCreateInput(plain, { ...to, sendValues: false })).not.toHaveProperty('headers')
    const savedHeaders = vi.fn(() => ({ Authorization: KEY }))
    const signedIn = cloudMcpCreateInput(local({ signedIn: true, savedHeaders }), to)
    expect(signedIn).toEqual({
      name: 'linear',
      owner: 'org',
      projectId: null,
      transport: 'http',
      url: 'https://mcp.linear.app/mcp'
    })
    expect(savedHeaders).not.toHaveBeenCalled()
  })

  it("sends a command server's variable names, never their values, with its agents and project", () => {
    const server = {
      name: 'pg',
      command: 'npx',
      args: ['-y', 'pg-mcp'],
      env: { DATABASE_URL: 'postgres://secret' }
    }
    const input = cloudMcpCreateInput(local({ server, agentsOff: ['codex'] }), {
      owner: 'you',
      projectId: 'env_0123456789',
      sendValues: false
    })
    expect(input).toEqual({
      name: 'pg',
      owner: 'you',
      projectId: 'env_0123456789',
      agentsOff: ['codex'],
      transport: 'command',
      command: 'npx',
      args: ['-y', 'pg-mcp'],
      envNames: ['DATABASE_URL']
    })
    expect(JSON.stringify(input)).not.toContain('postgres://secret')
  })
})
