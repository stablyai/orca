import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { RotationCheckDeps } from './claude-rotation-candidates'
import { recoverInterruptedSwap } from './claude-rotation-recover'
import { swapFolderLogins } from './claude-rotation-swap'
import {
  backupsOf,
  folder,
  login,
  NOW,
  removeTempRoots,
  request,
  setup,
  slotOf
} from './claude-rotation-swap.test-fixtures'
import { verifySwap } from './claude-rotation-verify'

// Every check runs on an in-memory keychain; touching the real one fails the test.
vi.mock('../../macos-keychain/generic-password', async (importOriginal) => {
  const refuse = (): never => {
    throw new Error('tests must not reach the real keychain')
  }
  return {
    ...(await importOriginal<object>()),
    readKeychainPassword: refuse,
    writeKeychainPassword: refuse,
    deleteKeychainPassword: refuse
  }
})

afterEach(removeTempRoots)

type Env = ReturnType<typeof setup>

/** Removes account b the way Orca does: its folder and its keychain item go. */
function removeB(env: Env): void {
  env.keychain.slots.delete('svc-b')
  rmSync(folder(env.folders, 'b').home, { recursive: true, force: true })
}

function details(stateFile: string): Record<string, unknown> | undefined {
  return JSON.parse(readFileSync(stateFile, 'utf8')).oauthAccount
}

/** A swap cut off after its first write: a holds b's login, and a's own is only in a backup. */
async function cutAfterFirstWrite(): Promise<Env> {
  const env = setup(['a', 'b'])
  env.keychain.crashOnWrite = 4
  await swapFolderLogins(folder(env.folders, 'a'), folder(env.folders, 'b'), request, env.deps)
  return env
}

/** Records that say which login each folder's account is; `saves` false fails every exchange. */
function records(saves: boolean): NonNullable<RotationCheckDeps['records']> {
  const names = new Map(Object.entries({ a: 'record-a', b: 'record-b' }))
  return {
    fingerprint: (id) => names.get(id) ?? null,
    identity: (id) => names.get(id) ?? null,
    exchange: async (x, y) => {
      if (!saves) {
        return false
      }
      const first = names.get(x) ?? ''
      names.set(x, names.get(y) ?? '')
      names.set(y, first)
      return true
    },
    save: async () => true
  }
}

it('ends a pending swap once a folder was removed with its account', async () => {
  const env = setup(['a', 'b'])
  const { keychain, deps, files } = env
  expect(
    (await swapFolderLogins(folder(env.folders, 'a'), folder(env.folders, 'b'), request, deps)).ok
  ).toBe(true)
  keychain.slots.set('svc-a', slotOf('a'))
  removeB(env)
  expect((await verifySwap(deps, true))?.outcome).toBe('folder_gone')
  expect(await files.loadJournal()).toBeNull()
  expect([...keychain.slots.keys()]).toEqual(['svc-a'])
  expect(keychain.slots.get('svc-a')).toEqual(slotOf('a'))
})

it('gives the surviving folder its own login back before ending a cut-off swap', async () => {
  const cut = await cutAfterFirstWrite()
  removeB(cut)
  expect(await recoverInterruptedSwap(cut.deps)).toBe('folder_gone')
  // The backup held the only copy of a's login; b's account went with its folder.
  expect(cut.keychain.slots.get('svc-a')).toEqual(slotOf('a'))
  expect(await cut.files.loadJournal()).toBeNull()
  expect([...cut.keychain.slots.keys()]).toEqual(['svc-a'])
})

it('waits while the surviving folder holds a login the server cannot name', async () => {
  const cut = await cutAfterFirstWrite()
  removeB(cut)
  const unnamed = { ...login('b'), accessToken: 'access-x', refreshToken: 'refresh-x' }
  cut.keychain.slots.set('svc-a', { ...slotOf('a'), claudeAiOauth: unnamed })
  expect(await recoverInterruptedSwap(cut.deps)).toBe('undecided')
  expect(cut.keychain.slots.get(backupsOf(cut.files).a)?.claudeAiOauth).toEqual(login('a'))
  // Once the server names it as b's, a gets its own login back.
  const refreshedB = { ...login('b'), refreshToken: 'refresh-b2' }
  cut.keychain.slots.set('svc-a', { ...slotOf('a'), claudeAiOauth: refreshedB })
  expect(await recoverInterruptedSwap(cut.deps)).toBe('folder_gone')
  expect(cut.keychain.slots.get('svc-a')).toEqual(slotOf('a'))
})

it('reports a cut-off swap whose surviving folder login stays unnamed past the give-up time', async () => {
  const cut = await cutAfterFirstWrite()
  removeB(cut)
  const unnamed = { ...login('b'), accessToken: 'access-x', refreshToken: 'refresh-x' }
  cut.keychain.slots.set('svc-a', { ...slotOf('a'), claudeAiOauth: unnamed })
  cut.deps.now = () => NOW + 1_000_000
  expect(await recoverInterruptedSwap(cut.deps)).toBe('needs_repair')
  expect(await recoverInterruptedSwap(cut.deps)).toBe('repair_waiting')
  expect(cut.keychain.slots.get(backupsOf(cut.files).a)?.claudeAiOauth).toEqual(login('a'))
})

it('leaves a third account signed in to the surviving folder', async () => {
  const cut = await cutAfterFirstWrite()
  removeB(cut)
  cut.keychain.slots.set('svc-a', { ...slotOf('a'), claudeAiOauth: login('c') })
  expect(await recoverInterruptedSwap(cut.deps)).toBe('folder_gone')
  expect(cut.keychain.slots.get('svc-a')?.claudeAiOauth).toEqual(login('c'))
  expect(await cut.files.loadJournal()).toBeNull()
})

it('keeps the login the surviving folder record names after a finished swap', async () => {
  // The records moved with the logins, so a keeps the login it was given.
  const moved = setup(['a', 'b'])
  moved.deps.records = records(true)
  const a = folder(moved.folders, 'a')
  expect((await swapFolderLogins(a, folder(moved.folders, 'b'), request, moved.deps)).ok).toBe(true)
  removeB(moved)
  expect((await verifySwap(moved.deps, true))?.outcome).toBe('folder_gone')
  expect(moved.keychain.slots.get('svc-a')?.claudeAiOauth).toEqual(login('b'))

  // The records could not move, so a's record still names its own login: that one goes back.
  const stayed = setup(['a', 'b'])
  stayed.deps.records = records(false)
  const b = folder(stayed.folders, 'b')
  expect((await swapFolderLogins(folder(stayed.folders, 'a'), b, request, stayed.deps)).ok).toBe(
    true
  )
  removeB(stayed)
  expect((await verifySwap(stayed.deps, true))?.outcome).toBe('folder_gone')
  expect(stayed.keychain.slots.get('svc-a')).toEqual(slotOf('a'))
  expect(await stayed.files.loadJournal()).toBeNull()
})

it('gives the surviving folder its own account details back with its login', async () => {
  // The details were placed before the records failed to save, so a's `.claude.json` names b.
  const env = setup(['a', 'b'])
  env.deps.records = records(false)
  const a = folder(env.folders, 'a')
  expect((await swapFolderLogins(a, folder(env.folders, 'b'), request, env.deps)).ok).toBe(true)
  expect(details(a.stateFile)?.emailAddress).toBe('b@example.test')
  removeB(env)
  // Details that cannot be written yet keep the journal, so the next pass writes them.
  writeFileSync(a.stateFile, '[]')
  expect((await verifySwap(env.deps, true))?.outcome).toBe('waiting')
  expect(env.keychain.slots.get('svc-a')).toEqual(slotOf('a'))
  expect(env.keychain.slots.get(backupsOf(env.files).a)?.claudeAiOauth).toEqual(login('a'))
  writeFileSync(a.stateFile, JSON.stringify({ projects: { '/work/a': {} } }))
  expect((await verifySwap(env.deps, true))?.outcome).toBe('folder_gone')
  expect(details(a.stateFile)).toEqual({
    accountUuid: 'aaaaaaaa-0000',
    emailAddress: 'a@example.test'
  })
  expect(await env.files.loadJournal()).toBeNull()
})

it('asks for a check once a surviving folder login stays unnamed past the give-up time', async () => {
  const env = setup(['a', 'b'])
  const { keychain, deps, files } = env
  // The records could not move, so a's record still names its own login.
  deps.records = records(false)
  const b = folder(env.folders, 'b')
  expect((await swapFolderLogins(folder(env.folders, 'a'), b, request, deps)).ok).toBe(true)
  removeB(env)
  const unnamed = { ...login('b'), accessToken: 'access-x', refreshToken: 'refresh-x' }
  keychain.slots.set('svc-a', { ...slotOf('a'), claudeAiOauth: unnamed })
  expect((await verifySwap(deps, true))?.outcome).toBe('waiting')
  deps.now = () => NOW + 1_000_000
  expect((await verifySwap(deps, true))?.outcome).toBe('needs_repair')
  expect((await verifySwap(deps, true))?.outcome).toBe('waiting')
  expect(keychain.slots.get(backupsOf(files).a)?.claudeAiOauth).toEqual(login('a'))
})

it('reports a removed folder whose surviving folder needed a backup that was gone', async () => {
  // A session gave a its own login back, but its details still name b, and the backup is gone.
  const back = setup(['a', 'b'])
  back.deps.records = records(false)
  const a = folder(back.folders, 'a')
  expect((await swapFolderLogins(a, folder(back.folders, 'b'), request, back.deps)).ok).toBe(true)
  back.keychain.slots.set('svc-a', slotOf('a'))
  back.keychain.slots.delete(backupsOf(back.files).a)
  removeB(back)
  expect((await verifySwap(back.deps, true))?.outcome).toBe('details_missing')
  expect(details(a.stateFile)?.emailAddress).toBe('b@example.test')
  expect(await back.files.loadJournal()).toBeNull()

  // a still holds b's login, and the only copy of its own went with the backup.
  const cut = await cutAfterFirstWrite()
  cut.keychain.slots.delete(backupsOf(cut.files).a)
  removeB(cut)
  expect(await recoverInterruptedSwap(cut.deps)).toBe('details_missing')
  expect(cut.keychain.slots.get('svc-a')?.claudeAiOauth).toEqual(login('b'))
  expect(await cut.files.loadJournal()).toBeNull()

  // Details placed with the records match the login a was given, so nothing is reported.
  const moved = setup(['a', 'b'])
  moved.deps.records = records(true)
  const b = folder(moved.folders, 'b')
  expect((await swapFolderLogins(folder(moved.folders, 'a'), b, request, moved.deps)).ok).toBe(true)
  moved.keychain.slots.delete(backupsOf(moved.files).b)
  removeB(moved)
  expect((await verifySwap(moved.deps, true))?.outcome).toBe('folder_gone')
})
