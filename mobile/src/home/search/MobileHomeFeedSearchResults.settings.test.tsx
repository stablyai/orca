import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { HomeSearchResults } from './home-search-model'

// Only the wiring is under test: the bot results keep their rows' settings, in Feed's menu.
vi.mock('react-native', () => ({ ScrollView: 'ScrollView', Text: 'Text', View: 'View' }))
vi.mock('lucide-react-native', () => ({ FolderGit2: 'FolderGit2' }))
vi.mock('./feed-start-actions', () => ({ feedStartActions: () => [] }))
vi.mock('../../agents/MobileAgentListRows', () => ({ MobileAgentListRows: 'MobileAgentListRows' }))
vi.mock('../../components/list/ListGroup', () => ({ ListRow: 'ListRow' }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../layout/responsive-layout', () => ({
  useResponsiveLayout: () => ({ isWideLayout: false, contentMaxWidth: 0 })
}))
vi.mock('../../theme/mobile-theme', () => ({ spacing: { lg: 16 }, type: {} }))
vi.mock('../../theme/themed-styles', () => ({
  useThemedStyles: () => ({}),
  themedStyleSheet: () => ({})
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({ useMobileColors: () => ({}) }))
vi.mock('../bots/MobileHomeBotRow', () => ({
  MobileHomeBotRows: 'MobileHomeBotRows',
  spansComputers: () => false
}))
vi.mock('../home-list-styles', () => ({ homeListStylesSheet: {} }))
vi.mock('../MobileHomeSectionHeading', () => ({
  MobileHomeSectionHeading: 'MobileHomeSectionHeading'
}))

const { MobileHomeFeedSearchResults } = await import('./MobileHomeFeedSearchResults')

describe('Feed search bot results', () => {
  it("leaves the settings on, long pressed into Feed's menu, and opens through the Home bot opener", () => {
    const onOpenBot = vi.fn()
    const onLongPressBot = vi.fn()
    const results = {
      bots: [{ key: 'b1', pairedHostId: 'h1' }],
      workspaces: [],
      agents: []
    } as unknown as HomeSearchResults
    let tree: ReturnType<typeof create> | undefined
    act(() => {
      tree = create(
        createElement(MobileHomeFeedSearchResults, {
          query: 'it',
          results,
          hosts: [],
          bottomInset: 0,
          agentHandlers: {} as never,
          onOpenBot,
          onLongPressBot,
          onOpenWorkspace: () => {}
        })
      )
    })
    const rows = tree!.root.findByType('MobileHomeBotRows' as never)
    expect(rows.props.settings).toBeUndefined()
    expect(rows.props.onOpen).toBe(onOpenBot)
    expect(rows.props.onLongPress).toBe(onLongPressBot)
  })
})
