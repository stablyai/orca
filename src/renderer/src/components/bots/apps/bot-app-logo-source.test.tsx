// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { BotLogoBare } from './BotAppRow'
import { BotToolLogo } from './BotToolAppRow'
import { botAppLogoSource } from './bot-app-logo-source'

afterEach(() => {
  cleanup()
})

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
      botAppLogoSource('custom-tool', 'https://mcp.example.com', 'http://cdn.example.com/icon.png')
    ).toBeNull()
    expect(
      botAppLogoSource('custom-tool', 'https://mcp.example.com', 'javascript:alert(1)')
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

describe('BotToolLogo rendering and fallback', () => {
  it('renders custom HTTPS URL icon with no-referrer and falls back to brand on image error', () => {
    const { container } = render(
      <BotToolLogo
        name="custom-notes"
        detail="https://mcp.notion.com/mcp"
        icon="https://cdn.example.com/broken.png"
      />
    )
    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('https://cdn.example.com/broken.png')
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer')

    fireEvent.error(img!)

    const fallbackImg = container.querySelector('img')
    expect(fallbackImg).not.toBeNull()
    expect(fallbackImg?.getAttribute('src')).not.toBe('https://cdn.example.com/broken.png')
  })

  it('falls back to Wrench when a custom HTTPS URL fails on a generic tool (tiled and bare)', () => {
    for (const bare of [false, true]) {
      const { container, unmount } = render(
        <BotLogoBare.Provider value={bare}>
          <BotToolLogo
            name="custom-internal"
            detail="https://mcp.internal.example/mcp"
            icon="https://cdn.example.com/broken.png"
          />
        </BotLogoBare.Provider>
      )
      const img = container.querySelector('img')
      expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer')

      fireEvent.error(img!)

      expect(container.querySelector('img')).toBeNull()
      expect(container.querySelector('svg.lucide-wrench')).not.toBeNull()
      unmount()
    }
  })

  it('renders configured Lucide glyph icons', () => {
    const { container } = render(
      <BotToolLogo name="my-cal" detail="https://mcp.example.com/cal" icon="calendar" />
    )
    expect(container.querySelector('svg.lucide-calendar')).not.toBeNull()
    expect(container.querySelector('svg.lucide-wrench')).toBeNull()
  })
})
