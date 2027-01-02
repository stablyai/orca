import { describe, expect, it } from 'vitest'
import { isValidElement, type ReactElement } from 'react'
import { threadRowPlaces } from './thread-row-places'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'

const BASE_VIEW: UnifiedSidebarView = {
  workspaces: false,
  threadGroupBy: 'repo',
  plainTerminals: false,
  closedThreads: false,
  reviews: true,
  newChatsStartIn: 'last',
  workspaceName: true,
  projectName: true,
  host: true,
  agentIcon: true,
  timestamp: true,
  status: true
}

const THREAD = { repo: null } as unknown as SidebarThread

describe('threadRowPlaces host toggle', () => {
  it('shows the host and server icon when view.host is true', () => {
    const { below } = threadRowPlaces({
      thread: THREAD,
      title: 'Fix bug',
      workspace: 'main',
      elsewhere: null,
      host: 'Ubuntu-24.04 (WSL)',
      namesProject: false,
      view: BASE_VIEW
    })
    expect(isValidElement(below)).toBe(true)
    const props = (below as ReactElement<{ name: string; icon?: unknown }>).props
    expect(props.name).toBe('main · Ubuntu-24.04 (WSL)')
    expect(props.icon).toBeDefined()
  })

  it('omits the host and server icon when view.host is false and workspace is shown', () => {
    const { below } = threadRowPlaces({
      thread: THREAD,
      title: 'Fix bug',
      workspace: 'main',
      elsewhere: null,
      host: 'Ubuntu-24.04 (WSL)',
      namesProject: false,
      view: { ...BASE_VIEW, host: false }
    })
    expect(isValidElement(below)).toBe(true)
    const props = (below as ReactElement<{ name: string; icon?: unknown }>).props
    expect(props.name).toBe('main')
    expect(props.icon).toBeUndefined()
  })

  it('hides the below line completely when view.host is false and nothing else is shown', () => {
    const { below } = threadRowPlaces({
      thread: THREAD,
      title: 'Fix bug',
      workspace: 'main',
      elsewhere: null,
      host: 'Ubuntu-24.04 (WSL)',
      namesProject: false,
      view: { ...BASE_VIEW, host: false, workspaceName: false }
    })
    expect(below).toBeUndefined()
  })
})
