// Perf contract for #58943 (STA-16709): a tab edit re-places Home only for the bot whose workspace changed,
// not across the whole bot roster.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { installBotHomeTabPlacement } from './bot-home-tab-placement'
import type * as BotHomeTabModule from '../../../../shared/bots/bot-home-tab'

const { BOT_COUNT, homeLookups } = vi.hoisted(() => {
  const workspaces: string[] = []
  return { BOT_COUNT: 6, homeLookups: { workspaces } }
})

vi.mock('@/lib/bot-catalog-read', () => ({
  readBots: () =>
    Array.from({ length: BOT_COUNT }, (_, index) => ({
      id: `bot-${index}`,
      hostId: 'local',
      chatSessionId: `home-${index}`,
      folderWorkspaceId: `ws-${index}`
    })),
  readBotsEnabled: () => true,
  subscribeToBotChanges: () => () => {}
}))

vi.mock('../../../../shared/bots/bot-home-tab', async (importOriginal) => {
  const actual = await importOriginal<typeof BotHomeTabModule>()
  return {
    ...actual,
    selectLocalBotHomeTabs: (...args: Parameters<typeof actual.selectLocalBotHomeTabs>) => {
      homeLookups.workspaces.push(args[1].folderWorkspaceId)
      return actual.selectLocalBotHomeTabs(...args)
    }
  }
})

function terminalTab(worktreeId: string, id: string): Tab {
  return {
    id,
    entityId: id,
    groupId: `group-${worktreeId}`,
    worktreeId,
    contentType: 'terminal',
    label: 'shell',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function seedBotWorkspaces(): Record<string, Tab[]> {
  const tabs: Record<string, Tab[]> = {}
  for (let index = 0; index < BOT_COUNT; index++) {
    const worktreeId = folderWorkspaceKey(`ws-${index}`)
    tabs[worktreeId] = [terminalTab(worktreeId, `tab-${index}`)]
  }
  useAppStore.setState({ workspaceSessionReady: true, unifiedTabsByWorktree: tabs })
  return tabs
}

const ALL_WORKSPACES = Array.from({ length: BOT_COUNT }, (_, index) => `ws-${index}`)

let stop: (() => void) | null = null

describe('installBotHomeTabPlacement', () => {
  afterEach(() => {
    stop?.()
    stop = null
    homeLookups.workspaces.length = 0
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('revisits only the bot whose workspace tabs changed', () => {
    const tabs = seedBotWorkspaces()
    stop = installBotHomeTabPlacement()
    expect([...homeLookups.workspaces].sort()).toEqual(ALL_WORKSPACES)
    homeLookups.workspaces.length = 0

    const edited = folderWorkspaceKey('ws-2')
    useAppStore.setState({
      unifiedTabsByWorktree: { ...tabs, [edited]: [{ ...tabs[edited]![0]!, label: 'renamed' }] }
    })

    expect(homeLookups.workspaces).toEqual(['ws-2'])
  })

  it('revisits nobody for a tab change outside every bot workspace', () => {
    const tabs = seedBotWorkspaces()
    stop = installBotHomeTabPlacement()
    homeLookups.workspaces.length = 0

    useAppStore.setState({
      unifiedTabsByWorktree: { ...tabs, 'wt-plain': [terminalTab('wt-plain', 'tab-plain')] }
    })

    expect(homeLookups.workspaces).toEqual([])
  })

  it('revisits every bot when the repos that decide workspace ownership change', () => {
    seedBotWorkspaces()
    stop = installBotHomeTabPlacement()
    homeLookups.workspaces.length = 0

    useAppStore.setState({ repos: [] })

    expect([...homeLookups.workspaces].sort()).toEqual(ALL_WORKSPACES)
  })
})
