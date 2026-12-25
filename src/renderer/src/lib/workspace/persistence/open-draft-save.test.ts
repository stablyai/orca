import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPureClientFreezeController } from '@/runtime/workspace-layout/server/pure-client-freeze-controller'
import { useAppStore } from '@/store'
import { registerSessionWriteFlush, saveOpenDraftsNow } from './open-draft-save'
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

beforeEach(() => {
  calls.length = 0
  Object.assign(refuses, { overlay: false, session: false, disk: false })
  const session = {
    get: async () => {
      throw new Error('unused')
    },
    patch: (...sent: unknown[]) => answer('session', sent),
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
      onReady: (controls) => registerSessionWriteFlush(controls.flushNowOrThrow)
    })
  ]
  received = ''
  onDisk = ''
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
