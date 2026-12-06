// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import {
  ACTIVITY_POPOVER_MARGIN,
  activityPopoverCollisionPadding,
  readAppHeaderHeight
} from './activity-inbox-popover-bounds'

const contentProps = vi.hoisted((): { current: Record<string, unknown> | null } => ({
  current: null
}))

vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverAnchor: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: (props: Record<string, unknown> & { children?: React.ReactNode }) => {
    contentProps.current = props
    return <div data-testid="popover-content">{props.children}</div>
  }
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('@/lib/bot-host-views', () => ({ useBotHostOffline: () => false }))
vi.mock('@/components/bots/BotAvatar', () => ({ BotAvatar: () => null }))

const { ActivityInboxBotItemPopoverFrame } = await import('./ActivityInboxBotItemPopover')

afterEach(() => {
  cleanup()
  contentProps.current = null
})

function renderFrame(headerHeight: string): void {
  const anchorStyle: React.CSSProperties & Record<'--app-header-height', string> = {
    '--app-header-height': headerHeight
  }
  render(
    <ActivityInboxBotItemPopoverFrame
      bot={fixtureCos}
      itemTitle="Item"
      open
      onOpenChange={() => {}}
      onOpenInBot={() => {}}
      // happy-dom does not inherit custom properties, so the anchor carries the app layout's value itself.
      renderAnchor={(_id, anchorRef) => (
        <div ref={anchorRef} style={anchorStyle}>
          row
        </div>
      )}
    >
      {() => <div>body</div>}
    </ActivityInboxBotItemPopoverFrame>
  )
}

describe('ActivityInboxBotItemPopover sizing', () => {
  it('keeps the popover below the title bar the row sits under', () => {
    renderFrame('48px')
    expect(contentProps.current?.collisionPadding).toEqual({
      top: 48 + ACTIVITY_POPOVER_MARGIN,
      right: ACTIVITY_POPOVER_MARGIN,
      bottom: ACTIVITY_POPOVER_MARGIN,
      left: ACTIVITY_POPOVER_MARGIN
    })
  })

  it('takes all the height Radix leaves inside those bounds, with no fixed cap', () => {
    renderFrame('36px')
    const className = String(contentProps.current?.className)
    expect(className).toContain('h-[var(--radix-popover-content-available-height')
    expect(className).not.toMatch(/\d+px,calc\(100vh/)
  })
})

describe('activity popover bounds', () => {
  it('reads the title bar height from the anchor', () => {
    const element = document.createElement('div')
    element.style.setProperty('--app-header-height', '30px')
    document.body.append(element)
    expect(readAppHeaderHeight(element)).toBe(30)
    element.remove()
  })

  it('treats a missing or bad title bar height as none', () => {
    const element = document.createElement('div')
    document.body.append(element)
    expect(readAppHeaderHeight(element)).toBe(0)
    element.style.setProperty('--app-header-height', 'auto')
    expect(readAppHeaderHeight(element)).toBe(0)
    element.remove()
    expect(activityPopoverCollisionPadding(-5).top).toBe(ACTIVITY_POPOVER_MARGIN)
  })
})
