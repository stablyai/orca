import { expect, it, vi } from 'vitest'
import { AgyAccountSelection } from './agy-account-selection'

const vault = (selectedAccountId: string | null) => ({
  selectedAccountId,
  accounts: [
    { id: 'a', email: 'a@example.com' },
    { id: 'b', email: 'b@example.com' }
  ]
})

function agyProcess() {
  const exits: (() => void)[] = []
  return {
    onExit: (listener: () => void) => exits.push(listener),
    exit: () => exits.forEach((exit) => exit())
  }
}

it('tells listeners of a new selection once known, and only the latest stays committed', async () => {
  const selection = new AgyAccountSelection()
  const heard: (() => boolean)[] = []
  selection.onChanged((committed) => heard.push(committed))
  // The first read of the vault is no change.
  selection.note(vault('a'))
  expect(await selection.atLaunch()).toBe('a')
  expect(heard).toHaveLength(0)

  selection.note(vault('b'))
  selection.note(vault('b'))
  expect(heard).toHaveLength(1)
  expect(selection.current()).toBe('b')
  expect(selection.email('b')).toBe('b@example.com')
  selection.note(vault('a'))
  expect(heard.map((committed) => committed())).toEqual([false, true])
})

it('reads the vault before a launch records an account, and knows nothing until then', async () => {
  const selection = new AgyAccountSelection()
  expect(selection.current()).toBeNull()
  selection.readWith(async () => selection.note(vault('a')))
  expect(await selection.atLaunch()).toBe('a')
})

it('puts the selected login back once the last agy on a previous account exits', () => {
  const selection = new AgyAccountSelection()
  const restore = vi.fn()
  selection.onOldLoginsGone(restore)
  selection.note(vault('a'))
  const chat = agyProcess()
  const listing = agyProcess()
  selection.started(chat)
  selection.started(listing)
  selection.note(vault('b'))
  const onNew = agyProcess()
  selection.started(onNew)

  listing.exit()
  expect(restore).not.toHaveBeenCalled()
  chat.exit()
  expect(restore).toHaveBeenCalledTimes(1)
  // A process on the selected account writes nothing over it.
  onNew.exit()
  expect(restore).toHaveBeenCalledTimes(1)
})

it("doesn't move chats to a selection agy's login couldn't be put on until a later launch reaches it or another is selected", () => {
  const selection = new AgyAccountSelection()
  const heard = vi.fn()
  const notMoved = vi.fn()
  selection.onChanged(heard)
  selection.onChatNotMoved(notMoved)
  selection.note(vault('a'))
  selection.note(vault('b'))
  expect(heard).toHaveBeenCalledTimes(1)
  // A chat prepared for `b` starts on `a`: it says so once, and nothing relaunches it for `b`.
  const failed = { key: 'a', target: 'b', failure: 'keychain access' }
  selection.prepared(failed)
  selection.spawned(agyProcess(), { sessionId: 'chat', key: 'a', prepared: failed })
  expect(notMoved).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'chat',
    to: 'b',
    reason: 'keychain access'
  })
  expect(selection.current()).toBe('b')
  expect(selection.target()).toBeNull()
  // A later launch that does reach `b` lets every chat move.
  selection.prepared({ key: 'b', target: 'b' })
  expect(selection.target()).toBe('b')
  expect(heard).toHaveBeenCalledTimes(2)

  selection.prepared(failed)
  selection.note(vault('a'))
  expect(selection.target()).toBe('a')
})

it('puts the selected login back after an agy that started on another account than selected exits', () => {
  const selection = new AgyAccountSelection()
  const restore = vi.fn()
  selection.onOldLoginsGone(restore)
  selection.note(vault('b'))
  const chat = agyProcess()
  selection.started(chat)
  selection.spawned(chat, { sessionId: 'chat', key: 'a' })
  chat.exit()
  expect(restore).toHaveBeenCalledOnce()
})

it('never waits on an agy whose login no saved account names before putting the selected one back', () => {
  const selection = new AgyAccountSelection()
  const restore = vi.fn()
  selection.onOldLoginsGone(restore)
  selection.note(vault('a'))
  const chat = agyProcess()
  const foreign = agyProcess()
  selection.started(chat)
  selection.started(foreign)
  selection.spawned(foreign, { sessionId: 'elsewhere' })
  selection.note(vault('b'))
  chat.exit()
  expect(restore).toHaveBeenCalledOnce()
  foreign.exit()
  expect(restore).toHaveBeenCalledOnce()
})

it('tracks drifting old-account processes, prunes after observation, and ignores fallback/null launches', () => {
  const s = new AgyAccountSelection()
  const d = (x: AgyAccountSelection, ...ids: string[]) => ids.map((id) => x.mayHaveDrifted(id))
  const procA = agyProcess()
  s.note(vault('a'))
  s.started(procA)
  expect(d(s, 'a', 'b')).toEqual([false, false])
  s.note(vault('b'))
  s.noteObservedLogin('b')
  expect(d(s, 'a', 'b', 'c')).toEqual([true, false, false])
  procA.exit()
  const afterExit = s.mayHaveDrifted('a')
  s.noteObservedLogin('b')
  expect([afterExit, s.mayHaveDrifted('a')]).toEqual([true, false])
  const stopC = s.track('c')
  const beforeExit = s.driftGeneration()
  stopC()
  s.noteObservedLogin('a', beforeExit)
  const keptC = s.mayHaveDrifted('c')
  s.noteObservedLogin('a', s.driftGeneration())
  expect([keptC, s.mayHaveDrifted('c')]).toEqual([true, false])
  const foreign = agyProcess()
  s.note(vault('a'))
  s.started(foreign)
  s.note(vault('b'))
  s.spawned(foreign, { sessionId: 'foreign' })
  expect(s.mayHaveDrifted('a')).toBe(false)
  const cold = new AgyAccountSelection()
  const beforeHydrate = cold.driftGeneration()
  cold.note({ ...vault('a'), driftingAccountIds: ['b'] })
  const hydrated = cold.mayHaveDrifted('b')
  cold.noteObservedLogin('a', beforeHydrate)
  const fb = agyProcess()
  cold.started(fb)
  const prepared = { key: 'b', target: 'a', failure: 'blocked' }
  cold.spawned(fb, { sessionId: 'fb', key: 'b', prepared })
  const ab = [{ id: 'a' }, { id: 'b' }]
  expect([hydrated, cold.mayHaveDrifted('b')]).toEqual([true, false])
  expect(cold.driftingAccountIdsFor('a', ab)).toEqual([])
  cold.noteObservedLogin('b')
  const repair = cold.beginSwitch('a')
  fb.exit()
  cold.noteObservedLogin('a', cold.driftGeneration())
  const beforePromote = cold.mayHaveDrifted('b')
  cold.noteObservedLogin('a', null)
  repair.end()
  expect([beforePromote, cold.mayHaveDrifted('b')]).toEqual([false, true])
  cold.noteObservedLogin('a')
  const midAdopt = cold.track('b', { markDrifting: false })
  const adopt = cold.beginSwitch(null)
  midAdopt()
  const abc = [...ab, { id: 'c' }]
  const preConfirm = cold.driftingAccountIdsFor('c', abc)
  adopt.confirmReadback(cold.driftGeneration())
  expect([preConfirm, cold.driftingAccountIdsFor('c', abc)]).toEqual([['b'], []])
  cold.note(vault('c'))
  adopt.end()
  cold.note(vault(null))
  cold.track('a')
  expect(d(cold, 'a', 'b')).toEqual([false, false])
})

it('unblocks stuck state and notifies listeners on first vault read after a pre-read unknown launch', () => {
  const selection = new AgyAccountSelection()
  const heard = vi.fn()
  selection.onChanged(heard)
  const proc = agyProcess()
  selection.started(proc)
  const failed = { key: '?', target: '', failure: 'decryption failed' }
  selection.prepared(failed)
  selection.spawned(proc, { sessionId: 'chat', key: '?', prepared: failed })
  expect(selection.target()).toBeNull()

  // Vault becomes readable with B already selected: notify so idle '?' chats retire.
  selection.note(vault('b'))
  expect(selection.target()).toBe('b')
  expect(heard).toHaveBeenCalledTimes(1)

  // Same recovery when the readable vault has no saved selection: stale pre-read stuck clears.
  const direct = new AgyAccountSelection()
  const directHeard = vi.fn()
  direct.onChanged(directHeard)
  const directProc = agyProcess()
  direct.started(directProc)
  direct.prepared(failed)
  direct.spawned(directProc, { sessionId: 'chat', key: '?', prepared: failed })
  direct.note(vault(null))
  expect(direct.target()).toBe('')
  expect(directHeard).toHaveBeenCalledTimes(1)
})
