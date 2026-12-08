import { describe, expect, it } from 'vitest'
import { botAppLogoSource } from './bot-app-logo-source'

describe('botAppLogoSource custom icon resolution', () => {
  it('resolves brand and Composio slugs from custom icon names', () => {
    expect(botAppLogoSource('custom-tool', 'https://mcp.example.com', 'notion')).toEqual({
      kind: 'brand',
      id: 'notion'
    })
    expect(botAppLogoSource('custom-tool', 'https://mcp.example.com', 'github')).toEqual({
      kind: 'brand',
      id: 'github'
    })
    expect(botAppLogoSource('custom-tool', 'https://mcp.example.com', 'jira')).toEqual({
      kind: 'composio',
      slug: 'jira'
    })
    expect(botAppLogoSource('custom-tool', 'https://mcp.example.com', 'figma')).toEqual({
      kind: 'composio',
      slug: 'figma'
    })
  })

  it.each(['calendar', 'mail', 'map-pin', 'Map_Pin', 'table', 'search', 'bar-chart-3'])(
    'resolves Lucide glyph icon %s',
    (icon) => {
      expect(botAppLogoSource('custom-tool', 'https://mcp.example.com', icon)).toEqual({
        kind: 'glyph',
        name: icon
      })
    }
  )

  it('resolves valid HTTPS URL icons and ignores unsafe URLs', () => {
    expect(
      botAppLogoSource('custom-tool', 'https://mcp.example.com', 'https://cdn.example.com/icon.png')
    ).toEqual({
      kind: 'url',
      url: 'https://cdn.example.com/icon.png'
    })

    expect(
      botAppLogoSource(
        'custom-tool',
        'https://mcp.example.com',
        'https://cdn.example.com/@org/icon.png'
      )
    ).toEqual({
      kind: 'url',
      url: 'https://cdn.example.com/@org/icon.png'
    })

    expect(
      botAppLogoSource('custom-tool', 'https://mcp.example.com', 'http://cdn.example.com/icon.png')
    ).toBeNull()
    expect(
      botAppLogoSource('custom-tool', 'https://mcp.example.com', 'javascript:alert(1)')
    ).toBeNull()
    expect(
      botAppLogoSource(
        'custom-tool',
        'https://mcp.example.com',
        'https://\t/user:pass@cdn.example.com/icon.png'
      )
    ).toBeNull()
  })

  it('falls back to name/host matching when custom icon name is unknown', () => {
    expect(
      botAppLogoSource('custom-tool', 'https://mcp.sentry.dev/mcp', 'nonexistent-glyph')
    ).toEqual({
      kind: 'brand',
      id: 'sentry'
    })
  })
})
