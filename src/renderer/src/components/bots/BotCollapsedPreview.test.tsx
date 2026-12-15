// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { stampBotHostEntries } from '@/lib/bot-catalog-host-entry'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { botPreviewFaceRing } from '../../../../shared/bots/bot-collapsed-preview'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import type { BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'

const hostStates: Record<string, string> = {
  local: 'live',
  'runtime:down': 'offline',
  'runtime:starting': 'connecting'
}
vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBotHostState: (hostId: string) => hostStates[hostId] ?? null,
  readBotItemsNeedingOwner: (bot: { id: string }) => (bot.id === 'items' ? 1 : 0),
  readBotPairedServerAsk: (bot: { id: string }) => bot.id === 'asking',
  subscribeToBotChanges: () => () => {}
}))

const row = (id: string, hostId: ExecutionHostId, isUnread: boolean) => ({
  bot: stampBotHostEntries(hostId, [makeTestBot({ id, paused: false })])[0],
  home: makeFolderWorkspace({ id: `home-${id}`, executionHostId: hostId, isUnread })
})

it("ranks a down host's bot as quiet while its folded face keeps the last known marks", () => {
  const rows = [
    row('items', 'local', false),
    row('asking', 'local', false),
    row('down', 'runtime:down', true),
    row('starting', 'runtime:starting', false)
  ]
  const working: BotHomeWorkersEntry = { own: 'working', workers: [], workerStatuses: [] }
  const homeWorkers = new Map([
    [getFolderWorkspaceHostIdentity(rows[2].home), working],
    [getFolderWorkspaceHostIdentity(rows[3].home), working]
  ])
  const { result } = renderHook(() => useBotPreviewFacts(rows, homeWorkers))
  expect(result.current.map(({ sortSignal }) => sortSignal)).toEqual([
    'attention',
    'attention',
    null,
    null
  ])
  // The folded faces read as they always have: Needs you items only, and a down host's cached state.
  expect(
    result.current.map(({ status, attention, unread }) => ({ status, attention, unread }))
  ).toEqual([
    { status: 'inactive', attention: true, unread: false },
    { status: 'inactive', attention: false, unread: false },
    { status: 'working', attention: false, unread: true },
    { status: 'working', attention: false, unread: false }
  ])
})

describe('botPreviewFaceRing precedence', () => {
  it('resolves attention over working, keeps working when unread, and returns null when idle', () => {
    expect(botPreviewFaceRing({ status: 'inactive', unread: false, paused: false })).toBeNull()
    expect(botPreviewFaceRing({ status: 'inactive', unread: true, paused: false })).toBeNull()
    expect(botPreviewFaceRing({ status: 'inactive', unread: false, paused: true })).toBeNull()

    expect(botPreviewFaceRing({ status: 'working', unread: false, paused: false })).toBe('working')
    expect(botPreviewFaceRing({ status: 'monitoring', unread: false, paused: false })).toBe(
      'working'
    )
    expect(botPreviewFaceRing({ status: 'working', unread: true, paused: false })).toBe('working')

    expect(
      botPreviewFaceRing({ status: 'permission', attention: false, unread: false, paused: false })
    ).toBe('attention')
    expect(
      botPreviewFaceRing({ status: 'failed', attention: false, unread: false, paused: false })
    ).toBe('attention')
    expect(
      botPreviewFaceRing({ status: 'unconfirmed', attention: false, unread: false, paused: false })
    ).toBe('attention')
    expect(
      botPreviewFaceRing({ status: 'working', attention: true, unread: false, paused: false })
    ).toBe('attention')
    expect(
      botPreviewFaceRing({ status: 'monitoring', attention: true, unread: true, paused: false })
    ).toBe('attention')
  })
})
