import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setPureClientPartitionFrozen } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { installPureClientOverlaySavers } from '@/runtime/workspace-layout/server/pure-client-freeze-controller'
import { useAppStore } from '@/store'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { setSnapshots } from './desktop-relay-write-plan'
import {
  registerSessionWriteFlush,
  resendDroppedDrafts,
  saveOpenDraftsNow
} from './open-draft-save'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'

const ENV = 'wsl:Ubuntu'
const calls: string[] = []
/** What main holds, and what of it was there when it wrote to disk. */
let received = ''
let onDisk = ''
const refuses = { overlay: false, session: false, disk: false }
const answer = async (what: keyof typeof refuses, sent?: object): Promise<void> => {
  calls.push(what)
  await Promise.resolve()
  if (refuses[what]) {
    throw new Error(`${what} refused`)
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
    patch: (...sent: unknown[]) => answer('session', sent),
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
    savePureClientDesktopOverlay: async (_environmentId: string, patch: object) => {
      await answer('overlay', patch)
      return true
    }
  }
  vi.stubGlobal('window', { api: { session }, addEventListener() {}, removeEventListener() {} })
  const stop = installPureClientOverlaySavers(useAppStore)
  setPureClientPartitionFrozen(ENV, true)
  stops = [
    stop,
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
})

afterEach(() => {
  stops.forEach((stop) => stop())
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

it('reports false from setSnapshots when a non-local snapshot with unsaved text is skipped', async () => {
  const localState = getDefaultWorkspaceSession()
  const remoteState = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      'app::/srv/ws': [
        {
          filePath: '/srv/ws/a.txt',
          relativePath: 'a.txt',
          worktreeId: 'app::/srv/ws',
          language: 'plaintext',
          dirtyDraftContent: 'unsaved remote text'
        }
      ]
    }
  }
  const stored = await setSnapshots(
    {
      set: async (_state, hostId) =>
        hostId === 'runtime:other-env' ? { status: 'skipped' } : { status: 'applied' }
    },
    [{ state: localState }, { state: remoteState, hostId: 'runtime:other-env' }]
  )
  expect(stored).toBe(false)
})

it('rejects when savePureClientDesktopOverlay returns false', async () => {
  window.api.session.savePureClientDesktopOverlay = async () => false
  openUnsaved('returned false', ENV)
  await expect(saveOpenDraftsNow()).rejects.toThrow()
})
