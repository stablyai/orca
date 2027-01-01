import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { getDefaultRightSidebarActivityItems } from './right-sidebar-default-activity-items'
import { getVisibleRightSidebarActivityItems } from './right-sidebar-activity-visibility'

const t = ((_: string, fallback: string) => fallback) as Translate

function items(overrides: Partial<Parameters<typeof getDefaultRightSidebarActivityItems>[0]> = {}) {
  return getDefaultRightSidebarActivityItems({
    t,
    explorerShortcut: '',
    sourceControlShortcut: '',
    checksShortcut: '',
    portsShortcut: '',
    ...overrides
  })
}

describe('group RightSidebar tabs', () => {
  it('places Management immediately after Home on a group home', () => {
    const visible = getVisibleRightSidebarActivityItems(
      items({ showsHomeTab: true, isGroupHome: true }),
      {
        isFolder: true,
        isFolderWorkspace: true,
        hasRemoteHost: false,
        isBot: false,
        isGroupHome: true
      }
    )

    expect(visible.map((item) => item.id)).toEqual(['bot-activity', 'bot-group-management'])
  })

  it('does not add Management to an ordinary bot page', () => {
    expect(items({ isBot: true, showsHomeTab: true }).map((item) => item.id)).not.toContain(
      'bot-group-management'
    )
  })
})
