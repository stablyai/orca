import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { isWslGuestProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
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

async function computer(platform: NodeJS.Platform) {
  const userData = await mkdtemp(join(tmpdir(), 'agy-ready-'))
  onTestFinished(() => rm(userData, { recursive: true, force: true }))
  const start = async () => {
    vi.resetModules()
    const environment = await import('#shared/app-lifecycle/app-environment')
    environment.setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => userData,
      getVersion: () => '0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const { agyWasReady, noteReadyAgy, readAgyReadiness } =
      await import('./agy-private-login-readiness')
    readAgyReadiness()
    const selection = await import('./agy-account-selection')
    return {
      selection,
      ready: agyWasReady,
      saw: (version: string | null) => noteReadyAgy(version, platform)
    }
  }
  return { userData, start }
}

// Changing sides mid-run would let a private launch and a shared-login restore overwrite each other.
it.each([
  ['darwin', '1.6.4', '1.6.5'],
  ['linux', '1.5.15', '1.5.16']
] as const)(
  'moves %s to private logins only at the start after a new enough agy, and never back',
  async (platform, old, enough) => {
    const { userData, start } = await computer(platform)
    let orca = await start()
    await orca.saw(old)
    await orca.saw(null)
    expect(orca.ready()).toBe(false)

    orca = await start()
    await orca.saw(enough)
    expect(orca.ready()).toBe(false)

    orca = await start()
    expect(orca.ready()).toBe(true)
    await orca.saw(null)
    await orca.saw(old)

    orca = await start()
    expect(orca.ready()).toBe(true)
    expect(await readdir(userData)).toHaveLength(1)
  }
)

// A newer agy on PATH must not move a computer whose chats run an older one: they would all stop.
it.skipIf(process.platform === 'win32' || isWslGuestProcess())(
  'counts only the agy its chats run, and turns private logins on at the next start',
  async () => {
    const { userData, start } = await computer(process.platform)
    const run = async (ownCommand: boolean) => {
      const { selection } = await start()
      selection.startAgyLoginWay(() => ownCommand)
      return selection
    }
    let selection = await run(true)
    const note = vi.spyOn(await import('./agy-private-login-readiness'), 'noteReadyAgy')
    selection.noteStockAgyVersion('1.6.5')
    expect(note).not.toHaveBeenCalled()

    selection = await run(false)
    selection.noteStockAgyVersion('1.6.5')
    await vi.waitFor(async () => expect(await readdir(userData)).toHaveLength(1))
    expect(selection.privateAntigravityAccountsEnabled()).toBe(false)

    selection = await run(false)
    expect(selection.privateAntigravityAccountsEnabled()).toBe(true)
  }
)
