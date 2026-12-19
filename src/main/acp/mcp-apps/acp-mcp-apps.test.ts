import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MCP_APP_MIME_TYPE,
  type AgentJournalMcpApp
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { McpAppConfirmationRequired } from '../../native-chat/mcp-apps/mcp-app-confirmation'
import {
  dropMcpAppModelContext,
  peekMcpAppModelContext,
  setMcpAppModelContext
} from '../../native-chat/mcp-apps/mcp-app-model-context'
import { readMcpAppSnapshot } from '../../native-chat/mcp-apps/mcp-app-snapshot'
import { MCP_HOST_LIST_RELAY_OWNER } from '../../bots/tool-relay/bot-tool-relay-grants'
import { RelayMcpAppStore } from '../../bots/tool-relay/bot-tool-relay-mcp-apps'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { acpDispatchPrompt } from '../turns/acp-prompt-content'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import {
  AcpMcpAppCapture,
  acpScopedServerAliases,
  createAcpMcpApps,
  type AcpMcpAppRelay
} from './acp-mcp-apps'

const tempDirs: string[] = []

function makeRelayMock(
  handler: (
    sessionId: string,
    server: string,
    method: string,
    params: Record<string, unknown>
  ) => Promise<unknown>
): AcpMcpAppRelay {
  const mcpApps = new RelayMcpAppStore()
  return {
    mcpApps,
    callMcpMethod: (sessionId, server, method, params) => handler(sessionId, server, method, params)
  }
}

function makeReadyChild(sessionId: string): AcpStructuredChild {
  return {
    sessionId,
    ended: false,
    journalClosed: null,
    lane: {} as AcpStructuredChild['lane'],
    turns: {} as AcpStructuredChild['turns']
  } as AcpStructuredChild
}

afterEach(() => {
  setAgentSessionAttachmentStore(null)
  dropMcpAppModelContext('chat-ctx')
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('ACP MCP Apps security boundaries and snapshot capture', () => {
  it('enforces live session, app visibility, and non-read-only confirmation in createAcpMcpApps', async () => {
    const called: { method: string; params: Record<string, unknown> }[] = []
    const relay = makeRelayMock(async (_sessionId, _server, method, params) => {
      called.push({ method, params })
      if (method === 'tools/call') {
        return { content: [{ type: 'text', text: 'done' }], structuredContent: { ok: true } }
      }
      if (method === 'resources/read') {
        return { contents: [{ uri: params.uri, mimeType: MCP_APP_MIME_TYPE, text: '<p>hi</p>' }] }
      }
      return { tools: [] }
    })
    relay.mcpApps.registerServer('chat-1', 'linear', {
      kind: 'http',
      owner: MCP_HOST_LIST_RELAY_OWNER,
      scope: 'host',
      folder: '/tmp/host',
      credentialId: 'cred-linear-1',
      mcpSessionId: null,
      protocolVersion: null
    })
    relay.mcpApps.recordToolsList('chat-1', 'linear', [
      {
        name: 'get_issue',
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: 'ui://linear/issue' } }
      },
      {
        name: 'delete_issue',
        annotations: { destructiveHint: true },
        _meta: { ui: { resourceUri: 'ui://linear/issue' } }
      },
      {
        name: 'model_only',
        annotations: { readOnlyHint: true },
        _meta: { ui: { visibility: ['model'] } }
      }
    ])

    const sessions = new Map<string, AcpStructuredChild>()
    const apps = createAcpMcpApps(sessions, 'Antigravity', relay)

    // Stopped chat is refused.
    await expect(
      apps.callTool('chat-1', { server: 'linear', tool: 'get_issue', arguments: {} })
    ).rejects.toThrow(/not running/i)

    sessions.set('chat-1', makeReadyChild('chat-1'))

    // Model-only tool (visibility omits 'app') and unknown tool are refused.
    await expect(
      apps.callTool('chat-1', { server: 'linear', tool: 'model_only', arguments: {} })
    ).rejects.toThrow(/cannot call model_only/i)
    await expect(
      apps.callTool('chat-1', { server: 'linear', tool: 'unknown_tool', arguments: {} })
    ).rejects.toThrow(/cannot call unknown_tool/i)

    // Non-read-only tool requires confirmation first, never calling upstream until confirmed.
    await expect(
      apps.callTool('chat-1', {
        server: 'linear',
        tool: 'delete_issue',
        arguments: { id: 'LIN-1' }
      })
    ).rejects.toBeInstanceOf(McpAppConfirmationRequired)
    expect(called).toHaveLength(0)

    // Confirmed non-read-only tool and read-only tool both succeed.
    const confirmed = await apps.callTool('chat-1', {
      server: 'linear',
      tool: 'delete_issue',
      arguments: { id: 'LIN-1' },
      confirmed: true
    })
    expect(confirmed.structuredContent).toEqual({ ok: true })

    const readOnly = await apps.callTool('chat-1', {
      server: 'linear',
      tool: 'get_issue',
      arguments: { id: 'LIN-2' }
    })
    expect(readOnly.content).toEqual([{ type: 'text', text: 'done' }])
    expect(called.map((c) => c.params.name)).toEqual(['delete_issue', 'get_issue'])
  })

  it('captures and persists MCP App snapshots from relay captures (with Antigravity scoped names) and native _meta.ui', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-mcp-app-store-'))
    tempDirs.push(dir)
    setAgentSessionAttachmentStore(new AgentSessionAttachmentStore(dir, { hasSession: () => true }))

    const relay = makeRelayMock(async (_sessionId, _server, method, params) => {
      if (method === 'resources/read') {
        return {
          contents: [
            {
              uri: params.uri,
              mimeType: MCP_APP_MIME_TYPE,
              text: '<!doctype html><div>Dashboard</div>',
              _meta: {
                ui: {
                  prefersBorder: true,
                  csp: { connectDomains: ['https://api.example.com'] }
                }
              }
            }
          ]
        }
      }
      return {}
    })
    relay.mcpApps.registerServer('chat-2', 'metrics', {
      kind: 'http',
      owner: MCP_HOST_LIST_RELAY_OWNER,
      scope: 'host',
      folder: '/tmp/host',
      credentialId: 'cred-metrics-1',
      mcpSessionId: 's1',
      protocolVersion: '2025-06-18'
    })
    relay.mcpApps.recordToolsList('chat-2', 'metrics', [
      {
        name: 'show_dashboard',
        description: 'Shows metrics',
        inputSchema: { type: 'object' },
        _meta: { ui: { resourceUri: 'ui://metrics/dash' } }
      }
    ])
    relay.mcpApps.recordToolCall('chat-2', 'metrics', {
      toolName: 'show_dashboard',
      arguments: { range: '24h' },
      rawResult: {
        content: [{ type: 'text', text: 'p95=12ms' }],
        structuredContent: { p95: 12 }
      }
    })

    const aliases = acpScopedServerAliases([
      {
        type: 'http',
        name: 'metrics_a1b2c3d4',
        url: 'http://127.0.0.1:4100/mcp-servers/cred-metrics-1/mcp?normalize=array-items&chat=chat-2&server=metrics',
        headers: []
      }
    ])
    const capture = new AcpMcpAppCapture('chat-2', relay, aliases)

    // 1. Relay capture correlated via Antigravity-scoped tool name.
    const attached = await new Promise<AgentJournalMcpApp>((resolve) => {
      capture.observe(
        {
          kind: 'tool-call',
          callId: 'call-1',
          name: 'mcp__metrics_a1b2c3d4__show_dashboard',
          input: { range: '24h' },
          state: 'completed'
        },
        undefined,
        resolve
      )
    })
    expect(attached.server).toBe('metrics')
    expect(attached.tool).toBe('show_dashboard')
    expect(attached.resourceUri).toBe('ui://metrics/dash')
    expect(attached.prefersBorder).toBe(true)

    const snapshot = await readMcpAppSnapshot(attached)
    expect(snapshot).toMatchObject({
      html: '<!doctype html><div>Dashboard</div>',
      csp: { connectDomains: ['https://api.example.com'] },
      input: { range: '24h' },
      result: {
        content: [{ type: 'text', text: 'p95=12ms' }],
        structuredContent: { p95: 12 }
      }
    })

    // 2. Native ACP `_meta.ui` fallback when no relay call was buffered.
    const nativeAttached = await new Promise<AgentJournalMcpApp>((resolve) => {
      capture.observe(
        {
          kind: 'tool-call',
          callId: 'call-2',
          name: 'show_dashboard',
          input: { range: '7d' },
          state: 'completed'
        },
        {
          meta: { ui: { resourceUri: 'ui://metrics/dash', server: 'metrics_a1b2c3d4' } },
          rawOutput: { content: [{ type: 'text', text: 'native' }], structuredContent: { p95: 9 } }
        },
        resolve
      )
    })
    expect(nativeAttached.server).toBe('metrics')
    const nativeSnapshot = await readMcpAppSnapshot(nativeAttached)
    expect(nativeSnapshot?.result?.structuredContent).toEqual({ p95: 9 })
  })

  it('prepends MCP App model context on normal ACP prompts while neutralizing @ and skipping slash commands', async () => {
    setMcpAppModelContext('chat-ctx', {
      itemId: 'item-1',
      server: 'charts',
      tool: 'show_chart',
      text: 'Selected @secret/file.ts'
    })
    const pending = peekMcpAppModelContext('chat-ctx')
    expect(pending).not.toBeNull()

    const session = {
      spec: {
        agent: 'antigravity' as const,
        dialect: { ...GENERIC_ACP_DIALECT, gluesTextBlocks: true as const }
      },
      connection: {
        initialize: vi.fn(async () => ({ protocolVersion: 1 }))
      },
      cwd: '/tmp'
    }

    const normal = await acpDispatchPrompt(
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Explain this' }] },
      session,
      undefined,
      pending?.text
    )
    expect(Array.isArray(normal)).toBe(true)
    const blocks = normal as { type: string; text?: string }[]
    expect(blocks[0]?.text).toContain('<mcp-app-context id="item-1">')
    expect(blocks[0]?.text).toContain('\u200B@secret/file.ts')
    expect(blocks[0]?.text?.endsWith('\n\n')).toBe(true)
    expect(blocks[1]?.text).toBe('Explain this')

    // Slash commands keep their own words without prepending app context.
    const command = await acpDispatchPrompt(
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/status' }] },
      session,
      undefined,
      pending?.text
    )
    expect(command).toEqual([{ type: 'text', text: '/status' }])
  })
})
