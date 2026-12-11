// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { stampBotHostEntries } from '@/lib/bot-catalog-host-entry'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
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
  subscribeToBotChanges: () => () => {}
}))
// What the bots' row lines say: Needs you items and a paired server's prompt.
const needing = new Set(['local/items', 'local/asking'])
vi.mock('./bot-row-needs-you', () => ({
  useBotsNeedingYou: () => needing
}))

const row = (id: string, hostId: ExecutionHostId, isUnread: boolean) => ({
  bot: stampBotHostEntries(hostId, [makeTestBot({ id, paused: false })])[0],
  home: makeFolderWorkspace({ id: `home-${id}`, executionHostId: hostId, isUnread })
})

it("takes Needs you from the rows' lines, and ranks a down host's bot as quiet", () => {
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
  // The folded faces show what the lines say, and nothing else; a down host's keeps its cached status.
  expect(
    result.current.map(({ status, attention, unread }) => ({ status, attention, unread }))
  ).toEqual([
    { status: 'inactive', attention: true, unread: false },
    { status: 'inactive', attention: true, unread: false },
    { status: 'working', attention: false, unread: true },
    { status: 'working', attention: false, unread: false }
  ])
})

it('a failed bot keeps its Needs-you rank and stays awake, though its line (and dot) says nothing', () => {
  const rows = [row('failed', 'local', false)]
  const failed: BotHomeWorkersEntry = { own: 'failed', workers: [], workerStatuses: [] }
  const homeWorkers = new Map([[getFolderWorkspaceHostIdentity(rows[0].home), failed]])
  const { result } = renderHook(() => useBotPreviewFacts(rows, homeWorkers))
  const [fact] = result.current
  expect(fact.attention).toBe(false)
  expect(fact.sortSignal).toBe('attention')
  // Hide sleeping reads this: never null, so a failed bot is never hidden.
  expect(fact.rankSignal).toBe('attention')
})
