import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { createPureClientFreezeController } from '@/runtime/workspace-layout/server/pure-client-freeze-controller'
import { setPureClientPartitionFrozen } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { useAppStore } from '@/store'
import {
  registerSessionWriteFlush,
  resendDroppedDrafts,
  saveOpenDraftsNow
} from './open-draft-save'
import { setSnapshots } from './desktop-relay-write-plan'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'

const ENV = 'wsl:Ubuntu'
const calls: string[] = []
/** What main holds, and what of it was there when it wrote to disk. */
let received = ''
let onDisk = ''
const refuses = { overlay: false, session: false, disk: false }
let refusesOverlayReturnFalse = false
const answer = async (what: keyof typeof refuses, sent?: object): Promise<boolean | void> => {
  calls.push(what)
  await Promise.resolve()
  if (refuses[what]) {
    throw new Error(`${what} refused`)
  }
  if (what === 'overlay' && refusesOverlayReturnFalse) {
    return false
  }
  received += JSON.stringify(sent ?? '')
}
const openUnsaved = (text: string, runtimeEnvironmentId?: string): void =>
  useAppStore.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    openFiles: [
      {
        id: 'note',
        filePath: '/home/dev/app/note.txt',
        relativePath: 'note.txt',
        worktreeId: 'app::/home/dev/app',
        language: 'plaintext',
        mode: 'edit',
        isDirty: true,
        runtimeEnvironmentId
      }
    ],
    editorDrafts: { note: text }
  })
let stops: (() => void)[] = []
/** A project move holds every partition: main answers the write, but stores nothing. */
let skips = false
/** Main drops a text whose tab it does not hold yet. */
let lacksTab = false

beforeEach(() => {
  calls.length = 0
  Object.assign(refuses, { overlay: false, session: false, disk: false })
  const session = {
    get: async () => {
      throw new Error('unused')
    },
    patch: async (...sent: unknown[]) => {
      await answer('session', sent)
    },
    patchEntries: async (...sent: unknown[]) => {
      await answer('session', skips || lacksTab ? undefined : sent)
      if (lacksTab) {
        return {
          status: 'applied' as const,
          normalizedEntries: { openFilesByWorktree: ['app::/home/dev/app'] }
        }
      }
      return { status: skips ? ('skipped' as const) : ('applied' as const) }
    },
    flush: async (options?: { unsavedTexts?: boolean }) => {
      onDisk = options?.unsavedTexts ? received : ''
      await answer('disk')
    },
    savePureClientDesktopOverlay: (_environmentId: string, patch: object) =>
      answer('overlay', patch)
  }
  vi.stubGlobal('window', { api: { session }, addEventListener() {}, removeEventListener() {} })
  const controller = createPureClientFreezeController(ENV, useAppStore.getState)
  controller.settle(true, false)
  stops = [
    () => controller.close(false),
    subscribeWorkspaceSessionHostWrites({
      store: useAppStore,
      api: session,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      onReady: (controls) =>
        registerSessionWriteFlush(controls.flushNowOrThrow, controls.resendUnkept)
    })
  ]
  received = ''
  onDisk = ''
  skips = false
  lacksTab = false
  refusesOverlayReturnFalse = false
})

afterEach(() => {
  stops.forEach((stop) => stop())
  setPureClientPartitionFrozen(ENV, false)
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('writes a text of a host workspace to disk before it resolves', async () => {
  // Main skips a frozen host's session partition, so only the overlay counts.
  openUnsaved('on the host', ENV)
  await saveOpenDraftsNow()
  expect(onDisk).toContain('"draftsSet"')
  expect(onDisk).toContain('on the host')
})

it('writes a text of a local workspace to disk before it resolves', async () => {
  openUnsaved('kept here')
  await saveOpenDraftsNow()
  expect(onDisk).toContain('kept here')
})

it.each(['overlay', 'session', 'disk'] as const)(
  'rejects when the %s refuses a text, and sends it again the next time',
  async (what) => {
    openUnsaved('typed', ENV)
    refuses[what] = true
    await expect(saveOpenDraftsNow()).rejects.toThrow()
    refuses[what] = false
    calls.length = 0
    await saveOpenDraftsNow()
    expect(calls).toContain(what)
  }
)

it.each(['the save itself', 'an earlier background save'])(
  'rejects while main skips %s, and saves the text once it takes writes',
  async (skipped) => {
    openUnsaved('kept here')
    skips = true
    if (skipped === 'an earlier background save') {
      await vi.waitFor(() => expect(calls).toContain('session'))
    }
    await expect(saveOpenDraftsNow()).rejects.toThrow()
    await expect(saveOpenDraftsNow()).rejects.toThrow()
    skips = false
    await saveOpenDraftsNow()
    expect(onDisk).toContain('kept here')
  }
)

it('saves a text again that main dropped before it held the tab', async () => {
  openUnsaved('kept here')
  lacksTab = true
  // A text main never keeps, as of a workspace it dropped, must not fail every other save.
  await saveOpenDraftsNow()
  expect(onDisk).not.toContain('kept here')
  lacksTab = false
  await saveOpenDraftsNow()
  expect(onDisk).toContain('kept here')
})

it('saves a dropped text once main holds the tab, with no other change', async () => {
  openUnsaved('kept here')
  lacksTab = true
  await vi.waitFor(() => expect(calls).toContain('session'))
  lacksTab = false
  resendDroppedDrafts()
  await vi.waitFor(() => expect(received).toContain('kept here'))
})

it('rejects when a pending text cannot be written yet', async () => {
  openUnsaved('kept here')
  useAppStore.setState({ hydrationSucceeded: false })
  await expect(saveOpenDraftsNow()).rejects.toThrow()
})

it('rejects on keyed session skip or overlay refusal false and retries cleanly', async () => {
  openUnsaved('first')
  await saveOpenDraftsNow()
  useAppStore.setState({ activeWorktreeId: 'app::/home/dev/app' })
  skips = true
  await expect(saveOpenDraftsNow()).rejects.toThrow()
  skips = false
  await saveOpenDraftsNow()
  expect(onDisk).toContain('app::/home/dev/app')

  openUnsaved('refused-draft', ENV)
  refusesOverlayReturnFalse = true
  await expect(saveOpenDraftsNow()).rejects.toThrow()
  refusesOverlayReturnFalse = false
  await saveOpenDraftsNow()
  expect(onDisk).toContain('refused-draft')
})

it('flushes frozen overlays in setSnapshots and ignores skipped non-draft SSH snapshots', async () => {
  openUnsaved('frozen-before-lock', ENV)
  refusesOverlayReturnFalse = true
  const flushes: unknown[] = []
  const api = {
    set: async (_s: unknown, hostId?: string) => ({
      status: hostId === 'ssh:box' ? ('skipped' as const) : ('applied' as const)
    }),
    flush: async (opts?: { unsavedTexts?: boolean }) => void flushes.push(opts)
  }
  const empty = getDefaultWorkspaceSession()
  expect(await setSnapshots(api, [{ state: empty }, { state: empty, hostId: 'ssh:box' }])).toBe(
    false
  )
  expect(flushes).toEqual([])
  refusesOverlayReturnFalse = false
  expect(await setSnapshots(api, [{ state: empty }, { state: empty, hostId: 'ssh:box' }])).toBe(
    true
  )
  expect(received).toContain('frozen-before-lock')
  expect(flushes).toEqual([{ unsavedTexts: true }])
  const sshDraft = {
    ...empty,
    openFilesByWorktree: {
      ws: [
        {
          filePath: '/a.txt',
          relativePath: 'a.txt',
          worktreeId: 'ws',
          language: 'plaintext',
          dirtyDraftContent: 'ssh'
        }
      ]
    }
  }
  expect(await setSnapshots(api, [{ state: empty }, { state: sshDraft, hostId: 'ssh:box' }])).toBe(
    false
  )
})
