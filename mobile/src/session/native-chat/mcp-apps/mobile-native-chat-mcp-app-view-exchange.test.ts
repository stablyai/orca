import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentSessionMcpAppView } from '../../../../../src/shared/mcp-apps/mcp-app-view-record'
import {
  mobileNativeChatMcpAppViewNeedsNetwork,
  startMobileNativeChatMcpAppViewExchange
} from './mobile-native-chat-mcp-app-view-exchange'

const VIEW: AgentSessionMcpAppView = {
  server: 'fixture',
  tool: 'show_counter',
  resourceUri: 'ui://fixture/counter.html',
  html: '<body><p id="view">counter</p></body>',
  htmlLength: 37,
  input: { label: 'Release checklist' },
  result: { content: [], structuredContent: { count: 3 } },
  canCallTools: true,
  canReadResources: true
}

type Posted = { type?: string; html?: string; id?: number; method?: string; result?: unknown }

function start(view: AgentSessionMcpAppView = VIEW, pressing = { now: false }) {
  const posted: Posted[] = []
  const opened: string[] = []
  const exchange = startMobileNativeChatMcpAppViewExchange({
    view,
    title: 'Counter',
    post: (message) => void posted.push(JSON.parse(JSON.stringify(message))),
    surface: () => ({
      theme: { colorScheme: 'dark', tokens: { '--background': '#111' } },
      displayMode: 'inline',
      container: {}
    }),
    handlers: {
      openLink: (url) => {
        opened.push(url)
        return true
      }
    },
    hostVersion: '1.0.0',
    pressed: () => pressing.now
  })
  return { exchange, posted, opened, pressing }
}

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('MCP App view on a phone', () => {
  it("hands the shell's frame the view to nest, then answers the view through it", async () => {
    const { exchange, posted } = start()
    exchange.bridge.setToolInput(VIEW.input)
    exchange.bridge.setToolResult(VIEW.result ?? { content: [] })
    expect(posted).toEqual([])

    exchange.frameLoaded()
    expect(posted[0]?.type).toBe('orca-visual-document')
    // The policy comes before any byte of the view, and the frame gives it no network.
    const document = posted[0]?.html ?? ''
    expect(document.indexOf('Content-Security-Policy')).toBeLessThan(document.indexOf('id="view"'))
    expect(document).toContain("connect-src 'none'")

    exchange.receive({
      jsonrpc: '2.0',
      id: 1,
      method: 'ui/initialize',
      params: { protocolVersion: '2026-01-26', appCapabilities: {} }
    })
    await settled()
    expect(posted[1]).toMatchObject({
      id: 1,
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'orca', version: '1.0.0' },
        hostCapabilities: { message: { text: {} }, serverTools: {} },
        hostContext: {
          platform: 'mobile',
          displayMode: 'inline',
          availableDisplayModes: ['inline', 'fullscreen'],
          theme: 'dark'
        }
      }
    })
    // A phone does not attach context to the next message, so it does not offer to take it.
    expect(JSON.stringify(posted[1])).not.toContain('updateModelContext')

    exchange.receive({ jsonrpc: '2.0', method: 'ui/notifications/initialized' })
    expect(posted.slice(2).map((message) => message.method)).toEqual([
      'ui/notifications/tool-input',
      'ui/notifications/tool-result'
    ])
  })

  it('refuses what a phone does not offer and drops what is not the view speaking', async () => {
    const { exchange, posted } = start()
    exchange.frameLoaded()
    exchange.receive({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} })
    exchange.receive({ jsonrpc: '2.0', method: 'ui/notifications/initialized' })
    await settled()
    const before = posted.length
    exchange.receive({ jsonrpc: '2.0', id: 2, method: 'ui/update-model-context', params: {} })
    exchange.receive('not a message')
    exchange.receive({ orcaMcpAppShell: 'another-channel', type: 'open-link', url: 'https://x.y' })
    await settled()
    expect(posted.slice(before)).toEqual([
      { jsonrpc: '2.0', id: 2, error: { code: -32601, message: 'Method not found.' } }
    ])
  })

  it('opens a link only while the person presses inside the view, however the view asks', async () => {
    const { exchange, opened, pressing } = start()
    exchange.frameLoaded()
    exchange.receive({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} })
    exchange.receive({ jsonrpc: '2.0', method: 'ui/notifications/initialized' })
    await settled()
    exchange.receive({
      jsonrpc: '2.0',
      id: 2,
      method: 'ui/open-link',
      params: { url: 'https://a.example' }
    })
    await settled()
    expect(opened).toEqual([])
    pressing.now = true
    exchange.receive({
      jsonrpc: '2.0',
      id: 3,
      method: 'ui/open-link',
      params: { url: 'https://b.example' }
    })
    await settled()
    expect(opened).toEqual(['https://b.example/'])
  })

  it('does not draw a view that declares origins to reach', () => {
    expect(mobileNativeChatMcpAppViewNeedsNetwork(VIEW)).toBe(false)
    expect(
      mobileNativeChatMcpAppViewNeedsNetwork({
        ...VIEW,
        csp: { resourceDomains: ['https://cdn.example.com'] }
      })
    ).toBe(true)
    // An origin the host would not admit anywhere is no reason to hide the view.
    expect(
      mobileNativeChatMcpAppViewNeedsNetwork({ ...VIEW, csp: { connectDomains: ['http://x'] } })
    ).toBe(false)
  })
})

describe("the shell's frame document", () => {
  const shell = join(__dirname, '../../../../modules/orca-mobile-web-shell')
  const script = (file: string): string => {
    const text = readFileSync(join(shell, file), 'utf8')
    const body = text.slice(text.indexOf('<script>'), text.indexOf('</script>'))
    return body
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n')
  }
  const swift = script('ios/MobileWebShellChatVisualFrame.swift')
  const kotlin = script(
    'android/src/main/java/expo/modules/orcamobilewebshell/MobileWebShellChatVisualFrame.kt'
  )

  it('is the same script on iOS and Android', () => {
    expect(swift.length).toBeGreaterThan(200)
    expect(kotlin).toBe(swift)
  })

  it('relays up only what the nested document posts, before anything else is read', () => {
    const relay = swift.indexOf(
      "if (frame && event.source === frame.contentWindow) {\nhost.postMessage(event.data, '*')\nreturn\n}"
    )
    expect(relay).toBeGreaterThan(0)
    expect(relay).toBeLessThan(swift.indexOf('if (event.source !== host) return'))
    expect(swift.match(/host\.postMessage/g)).toHaveLength(1)
  })
})
