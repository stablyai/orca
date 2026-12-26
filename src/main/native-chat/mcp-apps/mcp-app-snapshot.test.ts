import { describe, expect, it } from 'vitest'
import {
  MCP_APP_MAX_SNAPSHOT_BYTES,
  MCP_APP_MIME_TYPE
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { readMcpAppDocument } from './mcp-app-snapshot'

const APP_URI = 'ui://demo/widget'

describe('readMcpAppDocument', () => {
  it('skips an empty or whitespace-only matching entry and returns the next valid document', () => {
    const reply = {
      contents: [
        { uri: APP_URI, mimeType: MCP_APP_MIME_TYPE, text: '   \n\t  ' },
        {
          uri: APP_URI,
          mimeType: MCP_APP_MIME_TYPE,
          text: '<html><body>Hello</body></html>',
          _meta: { ui: { prefersBorder: true } }
        }
      ]
    }

    expect(readMcpAppDocument(reply, APP_URI)).toEqual({
      html: '<html><body>Hello</body></html>',
      meta: { prefersBorder: true }
    })
  })

  it('skips a matching entry with neither text nor blob and returns a subsequent valid blob entry', () => {
    const html = '<html><body>From blob</body></html>'
    const reply = {
      contents: [
        { uri: APP_URI, mimeType: MCP_APP_MIME_TYPE },
        {
          uri: APP_URI,
          mimeType: MCP_APP_MIME_TYPE,
          blob: Buffer.from(html, 'utf8').toString('base64')
        }
      ]
    }

    expect(readMcpAppDocument(reply, APP_URI)).toEqual({
      html,
      meta: {}
    })
  })

  it('skips an oversized matching entry and returns a later valid entry within the byte cap', () => {
    const oversized = 'a'.repeat(MCP_APP_MAX_SNAPSHOT_BYTES + 1)
    const reply = {
      contents: [
        { uri: APP_URI, mimeType: MCP_APP_MIME_TYPE, text: oversized },
        { uri: APP_URI, mimeType: MCP_APP_MIME_TYPE, text: '<p>compact</p>' }
      ]
    }

    expect(readMcpAppDocument(reply, APP_URI)).toEqual({
      html: '<p>compact</p>',
      meta: {}
    })
  })

  it('returns null when every matching entry is empty or oversized', () => {
    const oversized = 'a'.repeat(MCP_APP_MAX_SNAPSHOT_BYTES + 1)
    const reply = {
      contents: [
        { uri: 'ui://other/widget', mimeType: MCP_APP_MIME_TYPE, text: '<p>wrong uri</p>' },
        { uri: APP_URI, mimeType: 'text/plain', text: 'wrong mime' },
        { uri: APP_URI, mimeType: MCP_APP_MIME_TYPE, text: '' },
        { uri: APP_URI, mimeType: MCP_APP_MIME_TYPE, text: oversized }
      ]
    }

    expect(readMcpAppDocument(reply, APP_URI)).toBeNull()
  })
})
