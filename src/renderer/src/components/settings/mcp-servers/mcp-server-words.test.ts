import { describe, expect, it } from 'vitest'
import {
  ALL_MCP_SERVER_WORKSPACES,
  type McpServer
} from '../../../../../shared/mcp-servers/mcp-servers'
import type { CopyTranslate } from '../../../../../shared/i18n/english-translate'
import { mcpServerKeyMissing, mcpServerNeedsSignIn, mcpServerStatus } from './mcp-server-words'

const SERVER: McpServer = {
  id: 'srv-1',
  name: 'ai-memory',
  detail: 'http://ai-memory:49374/mcp',
  transport: 'http',
  remote: false,
  agentsOff: [],
  workspaces: ALL_MCP_SERVER_WORKSPACES,
  sharedProcess: false
}

const t: CopyTranslate = (_key, fallback) => fallback

describe('mcpServerKeyMissing and mcpServerNeedsSignIn', () => {
  it('treats keyMissing servers as needing a key instead of sign-in', () => {
    const server: McpServer = { ...SERVER, keyMissing: true }
    expect(mcpServerKeyMissing(server)).toBe(true)
    expect(mcpServerNeedsSignIn(server)).toBe(false)
    expect(mcpServerStatus(server, undefined, 'Matrix', t)?.tone).toBe('attention')
  })

  it('infers keyMissing on older hosts when unreadable signIn pairs with lost-login problem', () => {
    const server: McpServer = { ...SERVER, signIn: { state: 'lost', unreadable: true } }
    const problem = { kind: 'failed' as const, reason: 'lost-login' as const, detail: 'missing' }
    expect(mcpServerKeyMissing(server, problem)).toBe(true)
    expect(mcpServerNeedsSignIn(server, problem)).toBe(false)
    expect(mcpServerKeyMissing(server)).toBe(false)
    expect(mcpServerNeedsSignIn(server)).toBe(true)
  })

  it('keeps lost, signed-out, and signed-in OAuth states separate', () => {
    const lostOAuth: McpServer = { ...SERVER, signIn: { state: 'lost' } }
    const signedOut: McpServer = { ...SERVER, signIn: { state: 'signed-out' } }
    const signedIn: McpServer = { ...SERVER, signIn: { state: 'signed-in', limited: false } }

    expect(mcpServerKeyMissing(lostOAuth)).toBe(false)
    expect(mcpServerNeedsSignIn(lostOAuth)).toBe(true)
    expect(mcpServerStatus(lostOAuth, undefined, 'Matrix', t)?.tone).toBe('attention')
    expect(mcpServerNeedsSignIn(signedOut)).toBe(true)
    expect(mcpServerNeedsSignIn(signedIn)).toBe(false)
    expect(mcpServerStatus(signedIn, undefined, 'Matrix', t)?.tone).toBe('success')
  })
})
