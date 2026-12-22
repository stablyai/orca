import { build } from 'esbuild'
import * as workerPaths from '../../persistence/profile-state/writer/profile-state-writer-worker-path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, beforeEach, afterAll, afterEach, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../../persistence/persistence-test-harness'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { ProfileStateWriterError } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { handleSettingsSet } from './settings-set-handler'
import { registerSettingsHandlers } from './settings'

type IpcHandler = (event: { sender: { id: number } }, ...args: unknown[]) => Promise<GlobalSettings>

const { ipcHandlers, ipcListeners } = vi.hoisted(() => ({
  ipcHandlers: new Map<string, IpcHandler>(),
  ipcListeners: new Map<string, (event: { returnValue?: GlobalSettings | null }) => void>()
}))

vi.mock('electron', () => ({
  nativeTheme: {},
  app: { getPath: () => tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      ipcHandlers.set(channel, handler)
    },
    on: (channel: string, handler: (event: { returnValue?: GlobalSettings | null }) => void) => {
      ipcListeners.set(channel, handler)
    },
    removeHandler: () => undefined
  }
}))
vi.mock('./settings-update-side-effects', () => ({
  applySettingsUpdateSideEffects: async () => {}
}))

let bundleRoot: string
beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'https-only-worker-'))
  await build({
    entryPoints: ['src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts'],
    outfile: join(bundleRoot, 'writer.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs'
  })
})
afterAll(() => rmSync(bundleRoot, { recursive: true, force: true }))

beforeEach(() => {
  vi.spyOn(workerPaths, 'resolveRecoveryWorkerPath').mockResolvedValue(
    join(bundleRoot, 'writer.js')
  )
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('persists HTTPS-only before the settings reply confirms it', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()

  await handleSettingsSet(
    store,
    undefined,
    { sender: { id: 7 } },
    { runtimePairingHttpsOnly: true }
  )

  expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)
  expect(readPersistedState().settings.runtimePairingHttpsOnly).toBe(true)
})

it('rolls HTTPS-only back when the durable save fails', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  await store.flushPendingOrThrowAsync()
  const write = vi
    .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
    .mockImplementationOnce(() => {
      throw new Error('settings write failed')
    })
  try {
    await expect(
      handleSettingsSet(store, undefined, { sender: { id: 7 } }, { runtimePairingHttpsOnly: true })
    ).rejects.toThrow('settings write failed')
  } finally {
    write.mockRestore()
  }

  expect(store.getSettings().runtimePairingHttpsOnly).not.toBe(true)
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  expect(createStore().getSettings().runtimePairingHttpsOnly).not.toBe(true)
})

it('keeps HTTPS-only live when disabling it fails indeterminately', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  await handleSettingsSet(
    store,
    undefined,
    { sender: { id: 7 } },
    { runtimePairingHttpsOnly: true }
  )
  await store.flushPendingOrThrowAsync()
  const failure = new ProfileStateWriterError('worker-exited', 'writer exited', 'indeterminate')
  const notified: Partial<GlobalSettings>[] = []
  store.onSettingsChanged((updates) => notified.push(updates))
  const write = vi
    .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
    .mockImplementationOnce(() => {
      throw failure
    })
  try {
    await expect(
      handleSettingsSet(store, undefined, { sender: { id: 7 } }, { runtimePairingHttpsOnly: false })
    ).rejects.toThrow(failure.message)
  } finally {
    write.mockRestore()
  }

  expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)
  expect(notified).toContainEqual(expect.objectContaining({ runtimePairingHttpsOnly: true }))
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  expect(createStore().getSettings().runtimePairingHttpsOnly).toBe(true)
})

it('reconciles HTTPS-only to the committed disable after an indeterminate failure', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  await handleSettingsSet(
    store,
    undefined,
    { sender: { id: 7 } },
    { runtimePairingHttpsOnly: true }
  )
  await store.flushPendingOrThrowAsync()
  const failure = new ProfileStateWriterError('worker-exited', 'writer exited', 'indeterminate')
  const notified: Partial<GlobalSettings>[] = []
  store.onSettingsChanged((updates) => notified.push(updates))
  const original = ProfileStateSqliteAuthority.prototype.writeSerializedDomains
  const write = vi
    .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
    .mockImplementationOnce(function (this: ProfileStateSqliteAuthority, ...args: unknown[]) {
      Reflect.apply(original, this, args)
      throw failure
    })
  try {
    await expect(
      handleSettingsSet(store, undefined, { sender: { id: 7 } }, { runtimePairingHttpsOnly: false })
    ).rejects.toThrow(failure.message)
  } finally {
    write.mockRestore()
  }

  expect(store.getSettings().runtimePairingHttpsOnly).toBe(false)
  expect(notified).toContainEqual(expect.objectContaining({ runtimePairingHttpsOnly: false }))
  await closeTestStores()
  expect(createStore().getSettings().runtimePairingHttpsOnly).toBe(false)
})

it('reconciles HTTPS-only to the committed enable after an indeterminate failure', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  await store.flushPendingOrThrowAsync()
  const failure = new ProfileStateWriterError('worker-exited', 'writer exited', 'indeterminate')
  const notified: Partial<GlobalSettings>[] = []
  store.onSettingsChanged((updates) => notified.push(updates))
  const original = ProfileStateSqliteAuthority.prototype.writeSerializedDomains
  const write = vi
    .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
    .mockImplementationOnce(function (this: ProfileStateSqliteAuthority, ...args: unknown[]) {
      Reflect.apply(original, this, args)
      throw failure
    })
  try {
    await expect(
      handleSettingsSet(store, undefined, { sender: { id: 7 } }, { runtimePairingHttpsOnly: true })
    ).rejects.toThrow(failure.message)
  } finally {
    write.mockRestore()
  }

  expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)
  expect(notified).toContainEqual(expect.objectContaining({ runtimePairingHttpsOnly: true }))
  await closeTestStores()
  expect(createStore().getSettings().runtimePairingHttpsOnly).toBe(true)
})

it('does not overwrite a newer enable with a stale indeterminate-disable readback', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  await handleSettingsSet(
    store,
    undefined,
    { sender: { id: 7 } },
    { runtimePairingHttpsOnly: true }
  )
  await store.flushPendingOrThrowAsync()
  const failure = new ProfileStateWriterError('worker-exited', 'writer exited', 'indeterminate')
  const originalWrite = ProfileStateSqliteAuthority.prototype.writeSerializedDomains
  const write = vi
    .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
    .mockImplementationOnce(function (this: ProfileStateSqliteAuthority, ...args: unknown[]) {
      Reflect.apply(originalWrite, this, args)
      throw failure
    })
  const pathGate = deferred()
  const pathEntered = deferred()
  vi.spyOn(workerPaths, 'resolveRecoveryWorkerPath').mockImplementationOnce(async () => {
    pathEntered.resolve()
    await pathGate.promise
    return join(bundleRoot, 'writer.js')
  })
  const originalRunDurableMutation = store.runDurableMutation
  const writeGate = deferred()
  try {
    const first = handleSettingsSet(
      store,
      undefined,
      { sender: { id: 7 } },
      { runtimePairingHttpsOnly: false }
    )
    const firstResult = expect(first).rejects.toThrow(failure.message)
    await pathEntered.promise
    const writeEntered = deferred()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate mock drives the real mutate callback and implements the store's runDurableMutation signature.
    store.runDurableMutation = (async (mutate: () => { rollback?: () => void }) => {
      const mutation = mutate()
      writeEntered.resolve()
      await writeGate.promise
      mutation.rollback?.()
      throw new Error('settings write failed')
    }) as typeof store.runDurableMutation
    const newer = handleSettingsSet(
      store,
      undefined,
      { sender: { id: 7 } },
      { runtimePairingHttpsOnly: true }
    )
    const newerResult = expect(newer).rejects.toThrow('settings write failed')
    await writeEntered.promise
    expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)
    pathGate.resolve()
    await firstResult
    // The readback observed disk before the newer enable; it must not overwrite the tentative live value.
    expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)
    writeGate.resolve()
    await newerResult
  } finally {
    write.mockRestore()
    store.runDurableMutation = originalRunDurableMutation
    pathGate.resolve()
    writeGate.resolve()
  }
})

it('recovers the committed policy when a newer enable fails after an uncertain disable', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  await handleSettingsSet(
    store,
    undefined,
    { sender: { id: 7 } },
    { runtimePairingHttpsOnly: true }
  )
  await store.flushPendingOrThrowAsync()
  const failure = new ProfileStateWriterError('worker-exited', 'writer exited', 'indeterminate')
  // The disable never commits, and neither does the newer enable.
  const write = vi
    .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
    .mockImplementationOnce(() => {
      throw failure
    })
    .mockImplementationOnce(() => {
      throw new Error('settings write failed')
    })
  const pathGate = deferred()
  const pathEntered = deferred()
  vi.spyOn(workerPaths, 'resolveRecoveryWorkerPath').mockImplementationOnce(async () => {
    pathEntered.resolve()
    await pathGate.promise
    return join(bundleRoot, 'writer.js')
  })
  try {
    const first = expect(
      handleSettingsSet(store, undefined, { sender: { id: 7 } }, { runtimePairingHttpsOnly: false })
    ).rejects.toThrow(failure.message)
    await pathEntered.promise
    await expect(
      handleSettingsSet(store, undefined, { sender: { id: 7 } }, { runtimePairingHttpsOnly: true })
    ).rejects.toThrow('settings write failed')
    pathGate.resolve()
    await first
    await vi.waitFor(() => expect(store.getSettings().runtimePairingHttpsOnly).toBe(true))
    expect(store.getSettledRuntimePairingHttpsOnly()).toBe(true)
  } finally {
    write.mockRestore()
    pathGate.resolve()
  }
})

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}

function gateNextDurableMutation(store: ReturnType<typeof createStore>, failAfterRelease = false) {
  const gate = deferred()
  let entered!: () => void
  const enteredPromise = new Promise<void>((done) => (entered = done))
  const original = store.runDurableMutation.bind(store)
  let gated = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate forwards mutate/options unchanged to the real durable mutation after release.
  store.runDurableMutation = (async (...args: unknown[]) => {
    if (gated) {
      gated = false
      entered()
      await gate.promise
      if (failAfterRelease) {
        throw new Error('settings write failed')
      }
    }
    return Reflect.apply(original, store, args)
  }) as typeof store.runDurableMutation
  return { gate, enteredPromise }
}

async function flushMacrotask(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

function registerIpc(store: ReturnType<typeof createStore>) {
  ipcHandlers.clear()
  ipcListeners.clear()
  registerSettingsHandlers(store)
  const set = ipcHandlers.get('settings:set')
  const get = ipcHandlers.get('settings:get')
  if (!set || !get) {
    throw new Error('settings IPC handlers were not registered')
  }
  return { set, get }
}

it('sync settings reads retain the committed policy while live settings are tentative', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  await store.updateSettingsAndFlush({ runtimePairingHttpsOnly: true })
  registerIpc(store)
  const gate = deferred()
  const entered = deferred()
  const original = store.runDurableMutation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate mock drives the real mutate callback and implements the store's runDurableMutation signature.
  store.runDurableMutation = (async (mutate: () => { rollback?: () => void }) => {
    const mutation = mutate()
    entered.resolve()
    await gate.promise
    mutation.rollback?.()
    throw new Error('settings write failed')
  }) as typeof store.runDurableMutation
  const write = store.updateSettingsAndFlush({ runtimePairingHttpsOnly: false })
  const failure = expect(write).rejects.toThrow('settings write failed')
  await entered.promise
  expect(store.getSettings().runtimePairingHttpsOnly).toBe(false)
  const reply = await new Promise<GlobalSettings | null | undefined>((resolve) => {
    ipcListeners.get('settings:get-sync')!({
      set returnValue(value) {
        resolve(value)
      }
    })
  })
  expect(reply?.runtimePairingHttpsOnly).toBe(true)
  gate.resolve()
  await failure
  store.runDurableMutation = original
})

it('does not settle a concurrent read until a combined consent and HTTPS-only save rolls back', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  const { set, get } = registerIpc(store)
  const gate = deferred()
  const entered = deferred()
  const original = store.runDurableMutation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate mock drives the real mutate callback and implements the store's runDurableMutation signature.
  store.runDurableMutation = (async (mutate: () => { rollback?: () => void }) => {
    const mutation = mutate()
    entered.resolve()
    await gate.promise
    mutation.rollback?.()
    throw new Error('settings write failed')
  }) as typeof store.runDurableMutation
  const write = set(
    { sender: { id: 7 } },
    { checkAgentCliUpdates: true, runtimePairingHttpsOnly: true }
  )
  const failure = expect(write).rejects.toThrow('settings write failed')
  await entered.promise
  // The combined consent save has already applied the tentative live policy.
  expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)
  let readSettled = false
  const readPromise = get({ sender: { id: 8 } }).then((settings) => {
    readSettled = true
    return settings
  })
  await flushMacrotask()
  expect(readSettled).toBe(false)

  gate.resolve()
  await failure
  store.runDurableMutation = original
  const settled = await readPromise
  expect(settled.runtimePairingHttpsOnly).not.toBe(true)
  expect(store.getSettledRuntimePairingHttpsOnly()).not.toBe(true)
})

it('does not settle a concurrent settings read until the HTTPS-only save completes', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  const { set, get } = registerIpc(store)
  const gated = gateNextDurableMutation(store)

  const writePromise = set({ sender: { id: 7 } }, { runtimePairingHttpsOnly: true })
  await gated.enteredPromise
  let readSettled = false
  const readPromise = get({ sender: { id: 8 } }).then((settings) => {
    readSettled = true
    return settings
  })
  await flushMacrotask()
  expect(readSettled).toBe(false)

  gated.gate.resolve()
  await expect(writePromise).resolves.toMatchObject({ runtimePairingHttpsOnly: true })
  await expect(readPromise).resolves.toMatchObject({ runtimePairingHttpsOnly: true })
})

it('does not confirm an unrelated write with the tentative value when the HTTPS-only save fails', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  const { set } = registerIpc(store)
  const gated = gateNextDurableMutation(store, true)

  const writePromise = set({ sender: { id: 7 } }, { runtimePairingHttpsOnly: true })
  const writeExpectation = expect(writePromise).rejects.toThrow('settings write failed')
  await gated.enteredPromise
  let unrelatedSettled = false
  const unrelatedPromise = set({ sender: { id: 9 } }, { theme: 'light' }).then((settings) => {
    unrelatedSettled = true
    return settings
  })
  await flushMacrotask()
  expect(unrelatedSettled).toBe(false)

  gated.gate.resolve()
  await writeExpectation
  const reply = await unrelatedPromise
  expect(reply).toMatchObject({ theme: 'light' })
  expect(reply.runtimePairingHttpsOnly).not.toBe(true)
})

it('broadcasts the restored HTTPS-only value when a durable save rolls back', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  await handleSettingsSet(
    store,
    undefined,
    { sender: { id: 7 } },
    { runtimePairingHttpsOnly: true }
  )
  await store.flushPendingOrThrowAsync()
  const notified: Partial<GlobalSettings>[] = []
  store.onSettingsChanged((updates) => {
    notified.push(updates)
  })
  const write = vi
    .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
    .mockImplementationOnce(() => {
      throw new Error('settings write failed')
    })
  try {
    await expect(
      handleSettingsSet(store, undefined, { sender: { id: 7 } }, { runtimePairingHttpsOnly: false })
    ).rejects.toThrow('settings write failed')
  } finally {
    write.mockRestore()
  }

  expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)
  expect(notified).toContainEqual(expect.objectContaining({ runtimePairingHttpsOnly: true }))
})
