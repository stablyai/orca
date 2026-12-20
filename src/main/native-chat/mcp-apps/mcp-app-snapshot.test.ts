import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'
import { CodexMcpAppCapture } from '../../codex/structured/mcp-apps/codex-mcp-apps'
import type { AgentJournalMcpApp } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { readMcpAppLinkTarget, readMcpAppSnapshot } from './mcp-app-snapshot'

it('routes only an issued ResourceLink through the captured hosted account', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-mcp-resource-target-'))
  setAgentSessionAttachmentStore(new AgentSessionAttachmentStore(root, { hasSession: () => true }))
  try {
    const resourceUri = 'ui://test/document'
    const uri = 'b24-disk://attachment/synthetic'
    const capture = new CodexMcpAppCapture(() => async (method, params) => {
      if (method === 'mcpServerStatus/list') {
        return { data: [] }
      }
      if (
        method === 'mcpServer/resource/read' &&
        params?.threadId === 'test-thread' &&
        params?.server === 'codex_apps' &&
        params?.originCallId === 'test-tool-call' &&
        params?.uri === resourceUri
      ) {
        return {
          contents: [
            { uri: resourceUri, mimeType: 'text/html;profile=mcp-app', text: '<p>Test</p>' }
          ]
        }
      }
      throw new Error('The resource route must identify the originating call.')
    })
    const app = await new Promise<AgentJournalMcpApp>((resolve) => {
      capture.observe(
        'test-thread',
        'test-turn',
        {
          type: 'mcpToolCall',
          id: 'test-tool-call',
          status: 'completed',
          server: 'codex_apps',
          tool: 'b24_dev.attach',
          appContext: { connectorId: 'test-connector', linkId: 'test-account', resourceUri },
          arguments: { link_id: 'test-account' },
          result: { content: [{ type: 'resource_link', uri, name: 'synthetic.docx' }] }
        },
        resolve
      )
    })
    await expect(readMcpAppLinkTarget(app, uri)).resolves.toEqual({
      connectorId: 'test-connector',
      linkId: 'test-account'
    })
    await expect(readMcpAppLinkTarget(app, `${uri}-unissued`)).resolves.toBeUndefined()
    await expect(readMcpAppLinkTarget({ ...app, server: 'local' }, uri)).resolves.toBeUndefined()
    expect(await readMcpAppSnapshot(app)).not.toHaveProperty('hostedTarget')
  } finally {
    setAgentSessionAttachmentStore(null)
    await rm(root, { recursive: true, force: true })
  }
})
