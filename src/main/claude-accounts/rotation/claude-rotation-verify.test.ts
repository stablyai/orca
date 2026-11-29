import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { tokenHash } from './claude-rotation-keychain'
import { swapFolderLogins } from './claude-rotation-swap'
import {
  backupsOf,
  folder,
  journalOf,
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

it.skipIf(process.platform === 'win32')(
  "keeps the journal while a folder's .claude.json cannot be looked at",
  async () => {
    const { folders, deps, files } = setup(['a', 'b'])
    const a = folder(folders, 'a')
    const b = folder(folders, 'b')
    expect((await swapFolderLogins(a, b, request, deps)).ok).toBe(true)
    // A path through a file fails with ENOTDIR, not ENOENT, as one without permission would.
    const blocked = { ...b, stateFile: join(a.stateFile, '.claude.json') }
    await files.saveJournal({ ...(await journalOf(files)), bFolder: blocked, meta: undefined })

    expect((await verifySwap(deps, true))?.outcome).toBe('waiting')
    expect((await journalOf(files)).meta).toMatch(/^error_/)

    await files.saveJournal({ ...(await journalOf(files)), bFolder: b })
    expect((await verifySwap(deps, true))?.outcome).toBe('ok')
    expect(await files.loadJournal()).toBeNull()
  }
)

it('reports a swap whose backup was gone past the give-up time', async () => {
  const { folders, keychain, deps, files } = setup(['a', 'b'])
  const a = folder(folders, 'a')
  expect((await swapFolderLogins(a, folder(folders, 'b'), request, deps)).ok).toBe(true)
  // A backup removed before the details were confirmed leaves nothing to place them from.
  await files.saveJournal({ ...(await journalOf(files)), meta: undefined })
  keychain.slots.delete(backupsOf(files).b)
  const details = readFileSync(a.stateFile, 'utf8')

  expect((await verifySwap(deps, true))?.outcome).toBe('waiting')
  expect((await journalOf(files)).meta).toBe('backup_missing')

  deps.now = () => NOW + 1_000_000
  expect((await verifySwap(deps))?.outcome).toBe('details_missing')
  expect(await files.loadJournal()).toBeNull()
  expect(readFileSync(a.stateFile, 'utf8')).toBe(details)
})

it('keeps both logins when a session starts in the chosen folder after the last session check', async () => {
  const { folders, keychain, deps, files } = setup(['a', 'b'])
  // The session check passes, and a session in b starts before the live writes and reads its login.
  let read: unknown = null
  const guard = {
    aRefresh: tokenHash('refresh-a'),
    bRefresh: tokenHash('refresh-b'),
    beforeWrite: async () => {
      read = (await keychain.read('svc-b'))?.claudeAiOauth
      return null
    }
  }
  const swapped = await swapFolderLogins(
    folder(folders, 'a'),
    folder(folders, 'b'),
    request,
    deps,
    guard
  )
  expect(swapped.ok).toBe(true)
  expect(read).toEqual(login('b'))
  // Refreshing that login writes it over the one the swap gave b.
  const refreshed = { ...slotOf('b'), claudeAiOauth: { ...login('b'), refreshToken: 'refresh-b2' } }
  keychain.slots.set('svc-b', refreshed)

  // The copy in a is spent, so a takes its own login back and neither account is lost.
  expect((await verifySwap(deps, true))?.outcome).toBe('reverted')
  expect(keychain.slots.get('svc-a')).toEqual(slotOf('a'))
  expect(keychain.slots.get('svc-b')).toEqual(refreshed)
  expect(await files.loadJournal()).toBeNull()
})
