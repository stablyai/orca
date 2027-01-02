import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import { decideBrowserPasswordSave } from './browser-password-save-decision'
import {
  closeBrowserPasswordSavePromptsForGuest,
  offerBrowserPasswordSave,
  respondToBrowserPasswordSavePrompt
} from './browser-password-save-prompts'
import { BrowserPasswordStore } from './browser-password-store'

vi.mock('../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    getRendererContextForGuest: (guestId: number) => ({
      browserPageId: `page-${guestId}`,
      renderer: { isDestroyed: () => false, send: () => {} }
    })
  }
}))

const SEAL_PREFIX = 'sealed:'

function installFakeSecretStore(options: { gap?: string | null; available?: boolean } = {}): void {
  setSecretStore({
    isEncryptionAvailable: () => options.available ?? true,
    // Reversible but not plaintext, so a test can tell sealed bytes from raw ones.
    encryptString: (plain) => Buffer.from(SEAL_PREFIX + Buffer.from(plain).toString('hex')),
    decryptString: (cipher) => {
      const text = cipher.toString()
      if (!text.startsWith(SEAL_PREFIX)) {
        throw new Error('not sealed by this store')
      }
      return Buffer.from(text.slice(SEAL_PREFIX.length), 'hex').toString()
    },
    describeProtectionGap: () => options.gap ?? null
  })
}

describe('BrowserPasswordStore', () => {
  let dir: string
  let filePath: string
  let clock: number
  const newStore = (): BrowserPasswordStore =>
    new BrowserPasswordStore(filePath, { now: () => clock })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-browser-passwords-test-'))
    filePath = join(dir, 'vault.json')
    clock = 1000
    installFakeSecretStore()
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    removeTreeSync(dir)
  })

  it('round-trips entries and passwords through a fresh instance, sealed on disk', () => {
    const added = newStore().add({
      origin: 'https://Example.com/login?next=1',
      username: 'alice@example.com',
      password: 'hunter2'
    })
    expect(added.ok && added.value.created).toBe(true)
    expect(newStore().addNever('http://never.test/path').ok).toBe(true)

    const onDisk = readFileSync(filePath, 'utf8')
    expect(onDisk).not.toContain('alice')
    expect(onDisk).not.toContain('example.com')
    expect(onDisk).not.toContain('hunter2')
    expect(JSON.parse(onDisk)).toMatchObject({ version: 1, format: 'orca-browser-passwords-v1' })

    const reopened = newStore()
    const list = reopened.list()
    expect(list).toEqual({
      ok: true,
      value: [
        {
          id: expect.any(String),
          origin: 'https://example.com',
          username: 'alice@example.com',
          createdAt: 1000,
          updatedAt: 1000,
          lastUsedAt: null
        }
      ]
    })
    const id = list.ok ? list.value[0].id : ''
    expect(reopened.getPassword(id)).toEqual({ ok: true, value: 'hunter2' })
    expect(reopened.listNever()).toEqual({ ok: true, value: ['http://never.test'] })
    expect(reopened.isNever('http://never.test/other')).toEqual({ ok: true, value: true })
    expect(reopened.isNever('https://never.test')).toEqual({ ok: true, value: false })
    expect(reopened.removeNever('http://never.test').ok).toBe(true)
    expect(newStore().listNever()).toEqual({ ok: true, value: [] })
  })

  it('never overwrites a vault it cannot unseal', () => {
    newStore().add({ origin: 'https://a.test', username: 'u', password: 'p' })
    const before = readFileSync(filePath, 'utf8')
    // A different key: the same file no longer unseals.
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(plain),
      decryptString: () => {
        throw new Error('wrong key')
      },
      describeProtectionGap: () => null
    })
    const store = newStore()
    expect(store.availability().available).toBe(false)
    expect(store.add({ origin: 'https://b.test', username: 'u', password: 'p' }).ok).toBe(false)
    expect(store.addNever('https://b.test').ok).toBe(false)
    expect(readFileSync(filePath, 'utf8')).toBe(before)
  })

  it('never overwrites a corrupt vault', () => {
    writeFileSync(filePath, '{"version":1,"format":"orca-browser-passwords-v1","index":')
    expect(newStore().add({ origin: 'https://a.test', username: 'u', password: 'p' }).ok).toBe(
      false
    )
    expect(readFileSync(filePath, 'utf8')).toBe(
      '{"version":1,"format":"orca-browser-passwords-v1","index":'
    )
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'never overwrites a vault it is denied reading',
    () => {
      newStore().add({ origin: 'https://a.test', username: 'u', password: 'p' })
      const before = readFileSync(filePath, 'utf8')
      chmodSync(filePath, 0o000)
      try {
        const store = newStore()
        expect(store.list()).toEqual({
          ok: false,
          reason: 'unavailable',
          message: 'Saved passwords exist but could not be read.'
        })
        expect(store.add({ origin: 'https://b.test', username: 'u', password: 'p' }).ok).toBe(false)
      } finally {
        chmodSync(filePath, 0o600)
      }
      expect(readFileSync(filePath, 'utf8')).toBe(before)
    }
  )

  it('refuses a password copied under another entry in the file', () => {
    const store = newStore()
    const bank = store.add({ origin: 'https://bank.test', username: 'u', password: 'bank-pw' })
    const evil = store.add({ origin: 'https://evil.test', username: 'u', password: 'evil-pw' })
    const bankId = bank.ok ? bank.value.entry.id : ''
    const evilId = evil.ok ? evil.value.entry.id : ''
    const file = JSON.parse(readFileSync(filePath, 'utf8'))
    file.passwords[evilId] = file.passwords[bankId]
    writeFileSync(filePath, JSON.stringify(file))

    const reopened = newStore()
    expect(reopened.getPassword(evilId)).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(reopened.getPassword(bankId)).toEqual({ ok: true, value: 'bank-pw' })
  })
})

it('updates only the account whose current password was typed on a change form without a username', () => {
  const saved = [
    { id: 'alice-id', username: 'alice', password: 'alice-old' },
    { id: 'bob-id', username: 'bob', password: 'bob-pw' },
    { id: 'carol-id', username: 'carol', password: 'shared-pw' },
    { id: 'dave-id', username: 'dave', password: 'shared-pw' }
  ]
  const change = (currentPassword: string, password: string) =>
    decideBrowserPasswordSave({
      username: null,
      password,
      currentPassword,
      formKind: 'change',
      saved
    })
  const alice = {
    kind: 'update',
    entryId: 'alice-id',
    username: 'alice',
    inferredUsername: true
  }
  expect(change('alice-old', 'new-pw')).toEqual({ ...alice, password: 'new-pw' })
  expect(change('alice-old', 'bob-pw')).toEqual({ ...alice, password: 'bob-pw' })
  expect(change('shared-pw', 'new-pw')).toEqual({ kind: 'save', username: '', password: 'new-pw' })
  expect(
    decideBrowserPasswordSave({
      username: null,
      password: 'new-pw',
      currentPassword: 'different-old',
      formKind: 'change',
      saved: [saved[0]]
    })
  ).toEqual({ ...alice, password: 'new-pw' })
})

describe('browser password save prompts with inferred usernames', () => {
  let dir: string
  let store: BrowserPasswordStore

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-browser-password-prompts-test-'))
    installFakeSecretStore()
    store = new BrowserPasswordStore(join(dir, 'vault.json'), { now: () => 1000 })
  })

  afterEach(() => {
    closeBrowserPasswordSavePromptsForGuest(1)
    closeBrowserPasswordSavePromptsForGuest(2)
    _resetSecretStoreForTests()
    removeTreeSync(dir)
  })

  const offerLogin = (input: {
    guestId?: number
    username: string | null
    password: string
  }): string => {
    const promptId = offerBrowserPasswordSave({
      guestId: input.guestId ?? 1,
      browserProfileId: 'default',
      vault: store,
      login: {
        origin: 'https://example.com',
        username: input.username,
        capture: {
          formSignature: 'login-form',
          kind: 'login',
          usernameFieldName: 'username',
          passwordFieldName: 'password',
          action: 'https://example.com/login',
          username: input.username,
          password: input.password,
          newPassword: null
        }
      }
    })
    expect(promptId).toBeTruthy()
    return promptId!
  }

  const offerChange = (input: { currentPassword: string; newPassword: string }): string => {
    const promptId = offerBrowserPasswordSave({
      guestId: 1,
      browserProfileId: 'default',
      vault: store,
      login: {
        origin: 'https://example.com',
        username: null,
        capture: {
          formSignature: 'change-form',
          kind: 'change',
          usernameFieldName: null,
          passwordFieldName: 'password',
          action: 'https://example.com/password',
          username: null,
          password: input.currentPassword,
          newPassword: input.newPassword
        }
      }
    })
    expect(promptId).toBeTruthy()
    return promptId!
  }

  it('lets an inferred current-password update switch to another saved or unsaved account without overwriting the guessed login', () => {
    const alice = store.add({ origin: 'https://example.com', username: 'alice', password: 'pw-x' })
    const bob = store.add({ origin: 'https://example.com', username: 'bob', password: 'pw-y' })
    const aliceId = alice.ok ? alice.value.entry.id : ''
    const bobId = bob.ok ? bob.value.entry.id : ''

    // Bob's live password matches Alice's saved pw-x; editing username to bob updates Bob, not Alice.
    const switchToBob = offerChange({ currentPassword: 'pw-x', newPassword: 'pw-z' })
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: switchToBob,
        action: 'save',
        username: 'bob',
        expectedMode: 'update'
      })
    ).toEqual({ ok: true })
    expect(store.getPassword(aliceId)).toEqual({ ok: true, value: 'pw-x' })
    expect(store.getPassword(bobId)).toEqual({ ok: true, value: 'pw-z' })

    // Editing an inferred prompt to an unsaved account creates that entry and leaves Alice intact.
    const switchToCarol = offerChange({ currentPassword: 'pw-x', newPassword: 'pw-carol' })
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: switchToCarol,
        action: 'save',
        username: 'carol',
        expectedMode: 'save'
      })
    ).toEqual({ ok: true })
    expect(store.getPassword(aliceId)).toEqual({ ok: true, value: 'pw-x' })
    const listed = store.list()
    const carol = listed.ok ? listed.value.find((entry) => entry.username === 'carol') : undefined
    expect(carol).toBeDefined()
    expect(store.getPassword(carol!.id)).toEqual({ ok: true, value: 'pw-carol' })

    // Editing to a saved username with surrounding spaces updates that exact entry, not 'bob'.
    const spacedBob = store.add({
      origin: 'https://example.com',
      username: ' bob ',
      password: 'pw-spaced'
    })
    const spacedBobId = spacedBob.ok ? spacedBob.value.entry.id : ''
    const switchToSpacedBob = offerChange({ currentPassword: 'pw-x', newPassword: 'pw-spaced-2' })
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: switchToSpacedBob,
        action: 'save',
        username: ' bob ',
        expectedMode: 'update'
      })
    ).toEqual({ ok: true })
    expect(store.getPassword(spacedBobId)).toEqual({ ok: true, value: 'pw-spaced-2' })
    expect(store.getPassword(bobId)).toEqual({ ok: true, value: 'pw-z' })

    // Keeping the inferred username updates that entry while its username is unchanged.
    const keepInferred = offerChange({ currentPassword: 'pw-x', newPassword: 'pw-alice-2' })
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: keepInferred,
        action: 'save',
        username: 'alice',
        expectedMode: 'update'
      })
    ).toEqual({ ok: true })
    expect(store.getPassword(aliceId)).toEqual({ ok: true, value: 'pw-alice-2' })
  })

  it('rejects stale save or update prompts when vault logins change while the prompt is open', () => {
    const alice = store.add({ origin: 'https://example.com', username: 'alice', password: 'pw-a' })
    const aliceId = alice.ok ? alice.value.entry.id : ''

    // Adding bob while open must stop a stale Save from overwriting bob's newer password.
    const promptId = offerChange({ currentPassword: 'pw-a', newPassword: 'pw-stale' })
    const bob = store.add({
      origin: 'https://example.com',
      username: 'bob',
      password: 'pw-bob-new'
    })
    const bobId = bob.ok ? bob.value.entry.id : ''
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId,
        action: 'save',
        username: 'bob',
        expectedMode: 'save'
      })
    ).toEqual({ ok: false, reason: 'stale' })
    expect(store.getPassword(bobId)).toEqual({ ok: true, value: 'pw-bob-new' })
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId,
        action: 'save',
        username: 'bob',
        expectedMode: 'update'
      })
    ).toEqual({ ok: true })
    expect(store.getPassword(bobId)).toEqual({ ok: true, value: 'pw-stale' })

    // Deleting bob while open must stop a stale Update from silently creating a new login.
    const savePromptId = offerLogin({ username: 'carol', password: 'pw-carol' })
    expect(store.remove(bobId).ok).toBe(true)
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: savePromptId,
        action: 'save',
        username: 'bob',
        expectedMode: 'update'
      })
    ).toEqual({ ok: false, reason: 'stale' })
    const afterDelete = store.list()
    expect(afterDelete.ok && afterDelete.value.some((entry) => entry.username === 'bob')).toBe(
      false
    )
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: savePromptId,
        action: 'save',
        username: 'bob',
        expectedMode: 'save'
      })
    ).toEqual({ ok: true })
    const createdBob = store.list()
    const newBobId = createdBob.ok
      ? createdBob.value.find((entry) => entry.username === 'bob')!.id
      : ''
    expect(store.getPassword(newBobId)).toEqual({ ok: true, value: 'pw-carol' })

    // Deleting a spaced username must not fall back to overwriting the trimmed sibling.
    const spaced = store.add({
      origin: 'https://example.com',
      username: ' bob ',
      password: 'pw-spaced'
    })
    const spacedId = spaced.ok ? spaced.value.entry.id : ''
    const spacedPromptId = offerLogin({ username: 'erin', password: 'pw-erin' })
    expect(store.remove(spacedId).ok).toBe(true)
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: spacedPromptId,
        action: 'save',
        username: ' bob ',
        expectedMode: 'update'
      })
    ).toEqual({ ok: false, reason: 'stale' })
    expect(store.getPassword(newBobId)).toEqual({ ok: true, value: 'pw-carol' })
    expect(
      respondToBrowserPasswordSavePrompt({ promptId: spacedPromptId, action: 'dismiss' })
    ).toEqual({ ok: true })

    // Renaming a locked or inferred update target must not overwrite the renamed entry under the old name.
    const lockedUpdateId = offerLogin({ username: 'alice', password: 'pw-alice-next' })
    expect(store.updateUsername(aliceId, 'alice-renamed').ok).toBe(true)
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: lockedUpdateId,
        action: 'save',
        username: 'alice',
        expectedMode: 'update'
      })
    ).toEqual({ ok: false, reason: 'stale' })
    expect(store.getPassword(aliceId)).toEqual({ ok: true, value: 'pw-a' })
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: lockedUpdateId,
        action: 'save',
        username: 'alice',
        expectedMode: 'save'
      })
    ).toEqual({ ok: true })
    expect(store.getPassword(aliceId)).toEqual({ ok: true, value: 'pw-a' })

    // Adding the origin to Never in another tab blocks saving from an already-open prompt.
    const tab1Prompt = offerLogin({ guestId: 1, username: 'dave', password: 'pw-d' })
    const tab2Prompt = offerLogin({ guestId: 2, username: 'frank', password: 'pw-f' })
    expect(respondToBrowserPasswordSavePrompt({ promptId: tab2Prompt, action: 'never' })).toEqual({
      ok: true
    })
    expect(
      respondToBrowserPasswordSavePrompt({
        promptId: tab1Prompt,
        action: 'save',
        username: 'dave',
        expectedMode: 'save'
      })
    ).toEqual({ ok: false, reason: 'failed' })
  })
})
