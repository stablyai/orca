import { expect, it } from 'vitest'
import { createClaudeMcpAppControls } from '../../sdk-transport/claude-agent-sdk-mcp-app-controls'
import type { ClaudeControlQuery } from '../../sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../claude-structured-session-state'
import { createClaudeMcpApps } from './claude-mcp-apps'

it("gives an app a tool's own error as a result, with its data", async () => {
  const failed = {
    content: [{ type: 'text', text: 'Track not available' }],
    structuredContent: { code: 'REGION' },
    isError: true
  }
  // As Claude Code 2.1.346 answers: an error result fails the request unless it was asked for.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controls only call `request`.
  const query = {
    request: async (body: Record<string, unknown>) => {
      if (body.soft_error_result !== true) {
        throw new Error('Track not available')
      }
      return { response: failed }
    }
  } as unknown as ClaudeControlQuery
  const mcp = {
    ...createClaudeMcpAppControls(
      (_subtype, invoke) => invoke(query),
      async (subtype) => {
        throw new Error(subtype)
      }
    ),
    status: async () => [{ name: 'player', status: 'connected', tools: [{ name: 'play' }] }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: app calls read only the connection and capabilities.
  const session = {
    connection: { closed: false, mcp },
    capabilities: ['mcp_call_result_not_for_model_v1', 'mcp_call_check_permissions_v1']
  } as unknown as ClaudeSession
  const apps = createClaudeMcpApps(new Map([['chat', session]]))

  await expect(
    apps.callTool('chat', { server: 'player', tool: 'play', arguments: {} })
  ).resolves.toEqual(failed)
})
