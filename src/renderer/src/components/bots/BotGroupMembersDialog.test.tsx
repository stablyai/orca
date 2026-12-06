// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { BotGroupMembersDialog } from './BotGroupMembersDialog'
import { useBotPickSearch } from './use-bot-pick-search'

const mocks = vi.hoisted(() => ({
  bots: new Array<Bot>(),
  openBotGroup: vi.fn(async (_group: BotGroup) => {}),
  rpc: vi.fn(async (_target: unknown, method: string, _params?: unknown): Promise<object> =>
    method === 'bots.roster' ? { bots: [] } : { group }
  )
}))
vi.mock('@/lib/bot-catalog', () => ({ useBots: () => mocks.bots }))
vi.mock('@/lib/bot-group-catalog', () => ({ openBotGroup: mocks.openBotGroup }))
vi.mock('@/lib/bot-group-list', () => ({ refreshBotGroups: vi.fn(async () => {}) }))
vi.mock('@/lib/keyboard/shortcut-platform', () => ({ getShortcutPlatform: () => 'darwin' }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (target: unknown, method: string, params?: unknown) =>
    mocks.rpc(target, method, params)
}))
vi.mock('./use-bot-group-delete', () => ({ useBotGroupDelete: () => vi.fn() }))
vi.mock('./use-bot-host-label', () => ({
  useBotHostLabel: (hostId: string) => (hostId === 'local' ? null : 'Workstation')
}))

function bot(id: string, name: string, hostId: ExecutionHostId = 'local'): Bot {
  return stampBotHost(hostId, {
    id,
    name,
    hostId: 'local',
    folder: name.toLowerCase(),
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  })
}

const group: BotGroup = {
  id: 'group-1',
  name: 'Crew',
  hostId: 'local',
  revision: 1,
  folder: 'group-crew',
  folderWorkspaceId: 'fw-g',
  createdAt: 1,
  members: [
    { botId: 'a', sessionId: 's-a' },
    { botId: 'b', sessionId: 's-b' }
  ],
  replyMode: { kind: 'mentions' }
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

afterEach(() => {
  cleanup()
  mocks.rpc.mockClear()
  mocks.openBotGroup.mockClear()
})

describe('BotGroupMembersDialog search', () => {
  const localBots = [bot('a', 'Fern'), bot('b', 'Moss'), bot('c', 'Ivy'), bot('d', 'Lichen')]
  const remoteBots = ['Fern South', 'Cedar', 'Birch', 'Willow'].map((name, index) =>
    bot(`remote-${index}`, name, 'runtime:workstation')
  )

  beforeEach(() => {
    mocks.bots = [...localBots, ...remoteBots]
  })

  it('keeps armed post-IME Enter and Shift+Enter from submitting while Create is enabled, and submits on Cmd+Enter', () => {
    const onClose = vi.fn()
    render(<BotGroupMembersDialog onClose={onClose} />)

    // Enable Create first so negative controls prove Enter/Shift+Enter do not submit.
    fireEvent.change(screen.getByPlaceholderText('Name your group'), {
      target: { value: 'Ready crew' }
    })
    fireEvent.click(screen.getByRole('option', { name: /^Moss/ }))
    fireEvent.click(screen.getByRole('option', { name: /^Ivy/ }))
    expect(button('Create').disabled).toBe(false)

    const search = screen.getByRole<HTMLInputElement>('combobox', { name: 'Search bots' })
    search.focus()
    fireEvent.change(search, { target: { value: 'fern' } })

    const localFern = screen.getByRole('option', { name: /^Fern This computer$/ })
    expect(search.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id)
    expect(search.getAttribute('aria-activedescendant')).toBe(localFern.id)
    // A query is one list across computers; each row still names its own.
    expect(screen.queryByRole('group', { name: 'Workstation' })).toBeNull()
    expect(screen.getByRole('option', { name: /^Fern South.*Workstation$/ })).toBeTruthy()

    mocks.rpc.mockClear()

    // IME candidate confirmation Enter neither selects nor submits.
    fireEvent.compositionStart(search)
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
    expect(localFern.getAttribute('aria-selected')).toBe('false')
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'bots.groups.create',
      expect.anything()
    )

    // Post-IME plain Enter toggles the active option without submitting.
    fireEvent.compositionEnd(search)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(localFern.getAttribute('aria-selected')).toBe('true')
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'bots.groups.create',
      expect.anything()
    )

    // Modified Enter (Shift+Enter) neither toggles nor submits while armed.
    fireEvent.keyDown(search, { key: 'Enter', shiftKey: true })
    expect(localFern.getAttribute('aria-selected')).toBe('true')
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'bots.groups.create',
      expect.anything()
    )

    // Escape clears query first without closing dialog; second Escape closes.
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(search.value).toBe('')
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(search)

    // Cmd+Enter submits the enabled form from the search combobox.
    fireEvent.keyDown(search, { key: 'Enter', metaKey: true })
    expect(mocks.rpc).toHaveBeenCalledWith(
      { kind: 'local' },
      'bots.groups.create',
      expect.objectContaining({ name: 'Ready crew', botIds: ['b', 'c', 'a'] })
    )
  })

  it('does not announce a polite live count for whitespace-only input', () => {
    render(<BotGroupMembersDialog onClose={() => {}} />)
    const search = screen.getByRole<HTMLInputElement>('combobox', { name: 'Search bots' })
    const liveRegions = () =>
      Array.from(document.querySelectorAll('[aria-live="polite"]')).map((el) => el.textContent)

    expect(liveRegions()).toEqual(['', ''])
    fireEvent.change(search, { target: { value: '   ' } })
    expect(liveRegions()).toEqual(['', ''])

    fireEvent.change(search, { target: { value: 'fern' } })
    expect(liveRegions()[0]).toBe('2 bots')
  })

  it('keeps Manage members search working in flat list mode', () => {
    render(<BotGroupMembersDialog group={group} onClose={() => {}} />)
    const search = screen.getByRole<HTMLInputElement>('combobox', { name: 'Search bots' })
    fireEvent.change(search, { target: { value: 'lichen' } })
    const lichen = screen.getByRole('option', { name: /Lichen/ })
    expect(search.getAttribute('aria-activedescendant')).toBe(lichen.id)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(lichen.getAttribute('aria-selected')).toBe('true')
    expect(button('Save').disabled).toBe(false)
  })

  it('does not trigger extra reconciliation renders on matching keystrokes', () => {
    const candidates = [...localBots, ...remoteBots].map((item) => ({
      item,
      key: `${item.hostId}:${item.id}`,
      name: item.name
    }))
    let renders = 0
    function Harness() {
      renders += 1
      const search = useBotPickSearch({
        candidates,
        isPicked: () => false,
        onPick: () => {}
      })
      return <input aria-label="Search bots" {...search.inputProps} />
    }
    render(<Harness />)
    renders = 0
    const input = screen.getByRole('combobox', { name: 'Search bots' })
    fireEvent.change(input, { target: { value: 'f' } })
    fireEvent.change(input, { target: { value: 'fe' } })
    fireEvent.change(input, { target: { value: 'fer' } })
    expect(renders).toBe(3)
  })

  // Last: the purpose it loads stays cached for the rest of the file.
  it('ranks a remote name hit above a local purpose hit, in the list and by arrow keys', async () => {
    mocks.rpc.mockImplementationOnce(async () => ({
      bots: [{ id: 'b', specialty: 'Tends the fern shelf' }]
    }))
    render(<BotGroupMembersDialog onClose={() => {}} />)
    await screen.findByText('Tends the fern shelf')
    const search = screen.getByRole<HTMLInputElement>('combobox', { name: 'Search bots' })
    fireEvent.change(search, { target: { value: 'fern' } })
    const names = () => screen.getAllByRole('option').map((option) => option.textContent)
    expect(names()).toEqual([
      'FFernThis computer',
      'FFern SouthWorkstation',
      'MMossTends the fern shelfThis computer'
    ])
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[1]?.id)
  })
})
