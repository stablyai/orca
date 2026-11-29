import { readFileSync, writeFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { recoverInterruptedSwap } from './claude-rotation-recover'
import { swapFolderLogins } from './claude-rotation-swap'
import { verifySwap } from './claude-rotation-verify'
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

it('does not finish a cut-off swap over a folder signed in to a third account since', async () => {
  const { folders, keychain, deps, files } = setup(['a', 'b'])
  const a = folder(folders, 'a')
  expect((await swapFolderLogins(a, folder(folders, 'b'), request, deps)).ok).toBe(true)
  // Both writes landed, but a quit came before the journal noted the second one; a was then
  // signed in to account c, which wrote its own details.
  const journal = await journalOf(files)
  await files.saveJournal({ ...journal, step: 'a_written', meta: undefined })
  keychain.slots.set('svc-a', { ...slotOf('a'), claudeAiOauth: login('c') })
  const third = { accountUuid: 'cccccccc-0000', emailAddress: 'c@example.test' }
  writeFileSync(a.stateFile, JSON.stringify({ oauthAccount: third }))

  expect(await recoverInterruptedSwap(deps)).toBe('needs_repair')
  expect(JSON.parse(readFileSync(a.stateFile, 'utf8')).oauthAccount).toEqual(third)
  expect((await journalOf(files)).step).toBe('a_written')
  expect(keychain.slots.get(backupsOf(files).a)?.claudeAiOauth).toEqual(login('a'))
})

it('reports a cut-off swap once its login stays unnamed past the give-up time', async () => {
  const { folders, keychain, deps, files } = setup(['a', 'b'])
  keychain.crashOnWrite = 4
  await swapFolderLogins(folder(folders, 'a'), folder(folders, 'b'), request, deps)
  // A session in a refreshed the login it was given, and the server cannot name the new one.
  const unnamed = { ...login('b'), accessToken: 'access-x', refreshToken: 'refresh-x' }
  keychain.slots.set('svc-a', { ...slotOf('a'), claudeAiOauth: unnamed })
  expect(await recoverInterruptedSwap(deps)).toBe('undecided')

  deps.now = () => NOW + 1_000_000
  expect(await recoverInterruptedSwap(deps)).toBe('needs_repair')
  expect(await recoverInterruptedSwap(deps)).toBe('repair_waiting')
  expect((await journalOf(files)).needsRepair).toBe(true)
  expect(keychain.slots.get(backupsOf(files).a)?.claudeAiOauth).toEqual(login('a'))

  // Once the server names it as b's, the swap finishes and the repair flag goes with it.
  keychain.slots.set('svc-a', {
    ...slotOf('a'),
    claudeAiOauth: { ...login('b'), refreshToken: 'refresh-b2' }
  })
  expect(await recoverInterruptedSwap(deps)).toBe('finished')
  const finished = await journalOf(files)
  expect(finished.step).toBe('b_written')
  expect(finished.needsRepair).toBeUndefined()
  expect(keychain.slots.get('svc-b')?.claudeAiOauth).toEqual(login('a'))
})

it('leaves the account details to the post-swap check when both folders hold the login of a', async () => {
  const { folders, keychain, deps, files } = setup(['a', 'b'])
  const a = folder(folders, 'a')
  const b = folder(folders, 'b')
  keychain.crashOnWrite = 4
  await swapFolderLogins(a, b, request, deps)
  // The second write landed before the quit, and the session in a then wrote its own login back.
  keychain.slots.set('svc-b', { ...slotOf('b'), claudeAiOauth: login('a') })
  keychain.slots.set('svc-a', slotOf('a'))
  const emailOf = (path: string) => JSON.parse(readFileSync(path, 'utf8')).oauthAccount.emailAddress

  expect(await recoverInterruptedSwap(deps)).toBe('written_back')
  const pending = await journalOf(files)
  expect(pending.step).toBe('b_written')
  expect(pending.meta).toBeUndefined()
  expect([emailOf(a.stateFile), emailOf(b.stateFile)]).toEqual(['a@example.test', 'b@example.test'])

  // b takes its own login back from the backup, and the details then follow the logins.
  expect((await verifySwap(deps, true))?.outcome).toBe('reverted')
  expect(keychain.slots.get('svc-b')?.claudeAiOauth).toEqual(login('b'))
  expect([emailOf(a.stateFile), emailOf(b.stateFile)]).toEqual(['a@example.test', 'b@example.test'])
  expect(await files.loadJournal()).toBeNull()
})
