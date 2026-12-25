import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPureClientFreezeController } from '@/runtime/workspace-layout/server/pure-client-freeze-controller'
import { useAppStore } from '@/store'
import { registerSessionWriteFlush, saveOpenDraftsNow } from './open-draft-save'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'

const ENV = 'wsl:Ubuntu'
const calls: string[] = []
const refuses = { overlay: false, session: false, disk: false }
const answer = async (what: keyof typeof refuses): Promise<void> => {
  calls.push(what)
  if (refuses[what]) {
    throw new Error(`${what} refused`)
  }
}
let stops: (() => void)[] = []

beforeEach(() => {
  calls.length = 0
  Object.assign(refuses, { overlay: false, session: false, disk: false })
  const session = {
    get: async () => {
      throw new Error('unused')
    },
    patch: () => answer('session'),
    flush: () => answer('disk'),
    savePureClientDesktopOverlay: () => answer('overlay')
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
        runtimeEnvironmentId: ENV
      }
    ],
    editorDrafts: { note: 'typed' }
  })
  calls.length = 0
})

afterEach(() => {
  stops.forEach((stop) => stop())
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('writes to disk after the texts arrived', async () => {
  await saveOpenDraftsNow()
  expect(calls).toContain('overlay')
  expect(calls).toContain('session')
  expect(calls.at(-1)).toBe('disk')
})

it.each(['overlay', 'session', 'disk'] as const)(
  'rejects when the %s refuses a text, and sends it again the next time',
  async (what) => {
    refuses[what] = true
    await expect(saveOpenDraftsNow()).rejects.toThrow()
    refuses[what] = false
    calls.length = 0
    await saveOpenDraftsNow()
    expect(calls).toContain(what)
  }
)
