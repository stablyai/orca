import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WslMoveKeptEdit } from '../../../../shared/wsl-move/wsl-move-kept-edit'
import { keptEditsThisStart, keptEditsToOffer, openKeptEdits } from './wsl-move-kept-edits-offer'

const ENV = 'wsl:Ubuntu'
const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  const opened: string[] = []
  const openedIn: (object | undefined)[] = []
  const recoveredFrom: (string | undefined)[] = []
  const disk = { isFull: false, drafts: 0 }
  return {
    /** Ids no longer kept here: handed over since the card was drawn. */
    handedOver: new Set<string>(),
    state,
    read: vi.fn(),
    refused: new Set<string>(),
    opened,
    openedIn,
    recoveredFrom,
    connected: true,
    disk
  }
})

vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/lib/workspace/persistence/open-draft-save', () => ({
  saveOpenDraftsNow: async () => {
    mocks.disk.drafts = mocks.opened.length
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.read }))
vi.mock('@/store/slices/runtime-status/views/runtime-status-subscriptions', () => ({
  runtimeHostStatusEntry: () => undefined
}))
vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: () => (mocks.connected ? 'connected' : 'disconnected')
}))
const hostRow = { worktreeId: 'app::/home/dev/app', executionHostId: 'runtime:wsl%3AUbuntu' }
vi.mock('@/components/editor/model-lifetime/retention/stranded-draft-workspace', () => ({
  strandedDraftWorkspace: (
    _state: unknown,
    worktreeId: string,
    { runtimeEnvironmentId }: { runtimeEnvironmentId?: string }
  ) => {
    if (runtimeEnvironmentId !== ENV) {
      return 'wait'
    }
    return worktreeId === hostRow.worktreeId ? hostRow : 'active'
  }
}))
vi.mock('@/lib/editor/unsaved-files/closed-unsaved-files-toast', () => ({
  reopenClosedUnsavedFiles: async (
    files: { content: string; workspace?: object; recoveredFrom?: string }[]
  ) => {
    mocks.opened.push(...files.map(({ content }) => content))
    mocks.openedIn.push(...files.map(({ workspace }) => workspace))
    mocks.recoveredFrom.push(...files.map((file) => file.recoveredFrom))
    return files.filter(({ content }) => mocks.refused.has(content))
  }
}))

const edit = (text: string, file: Partial<WslMoveKeptEdit['file']> = {}): WslMoveKeptEdit => ({
  id: `id-${text}`,
  projectName: 'app',
  environmentId: ENV,
  file: {
    filePath: '/home/dev/app/a.txt',
    relativePath: 'a.txt',
    worktreeId: 'app::/home/dev/app',
    language: 'plaintext',
    runtimeEnvironmentId: ENV,
    dirtyDraftContent: text,
    ...file
  }
})

const offered = async (...edits: WslMoveKeptEdit[]) =>
  (await keptEditsToOffer(edits, new Map())).map(({ file }) => file.dirtyDraftContent)

const open = (edits: WslMoveKeptEdit[]): ReturnType<typeof openKeptEdits> => {
  const listKeptEdits = async () => edits.filter(({ id }) => !mocks.handedOver.has(id))
  vi.stubGlobal('window', { api: { wslMove: { listKeptEdits } } })
  return openKeptEdits(edits)
}

afterEach(() => vi.unstubAllGlobals())

beforeEach(() => {
  keptEditsThisStart.opened.clear()
  mocks.handedOver.clear()
  mocks.connected = true
  mocks.refused.clear()
  mocks.opened = []
  mocks.openedIn = []
  mocks.recoveredFrom = []
  mocks.disk = { isFull: false, drafts: 0 }
  mocks.read.mockReset().mockResolvedValue({ content: 'on disk', truncated: false })
  mocks.state = {
    settings: {},
    openFiles: [],
    editorDrafts: {},
    strandedEditorDrafts: {},
    runtimeEnvironments: [{ id: ENV }],
    updateSettingsOrThrow: async (updates: object) => {
      if (mocks.disk.isFull) {
        throw new Error('disk full')
      }
      mocks.state.settings = { ...updates, draftsSavedBefore: mocks.disk.drafts }
    }
  }
})

it('leaves out texts that were saved, are open here, or were answered', async () => {
  mocks.state.openFiles = [{ ...edit('open').file, id: 'tab' }]
  // The orphan has no tab to reach it, so it still needs the offer.
  mocks.state.editorDrafts = { tab: 'open', gone: 'orphan' }
  mocks.state.strandedEditorDrafts = { ws: [edit('stranded').file] }
  mocks.state.settings = { wslMoveKeptEditsAnswered: ['id-answered'] }
  expect(
    await offered(
      edit('on disk'),
      edit('open'),
      edit('stranded'),
      edit('answered'),
      edit('orphan'),
      edit('lost')
    )
  ).toEqual(['orphan', 'lost'])
})

it('still opens a text that another file here also holds', async () => {
  mocks.state.openFiles = [{ ...edit('same').file, id: 'tab', filePath: '/home/dev/app/b.txt' }]
  mocks.state.editorDrafts = { tab: 'same' }
  expect(await offered(edit('same'))).toEqual(['same'])
  await open([edit('same')])
  expect(mocks.opened).toEqual(['same'])
})

it('asks no host that is not connected, and offers without asking when there is none to ask', async () => {
  mocks.connected = false
  const onSsh = edit('ssh', { runtimeEnvironmentId: undefined, externalSshTargetId: 'box' })
  expect(await offered(edit('waits'), onSsh)).toEqual(['ssh'])
  mocks.state.runtimeEnvironments = []
  expect(await offered(edit('host removed'))).toEqual(['host removed'])
  expect(mocks.read).not.toHaveBeenCalled()
})

it('offers another host’s text without comparing it with a file of the same path', async () => {
  mocks.read.mockResolvedValue({ content: 'same', truncated: false })
  const elsewhere = [{ externalSshTargetId: 'box' }, { runtimeEnvironmentId: 'other server' }]
  for (const file of elsewhere) {
    expect(await offered(edit('same', file))).toEqual(['same'])
  }
  expect(mocks.read).not.toHaveBeenCalled()
})

it('never wakes the host to compare, and offers a text whose file is gone there', async () => {
  mocks.read.mockRejectedValue(new Error('not found'))
  expect(await offered(edit('lost'))).toEqual(['lost'])
  expect(mocks.read.mock.calls[0]?.[3]).toMatchObject({ background: true, wake: false })
})

it('opens ten at a time and keeps offering the ones that did not open', async () => {
  const edits = Array.from({ length: 12 }, (_, index) => edit(`${index}`))
  mocks.refused.add('3')
  expect(await open(edits)).toMatchObject({ failed: 1 })
  expect(mocks.opened).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
  expect(await offered(...edits)).toEqual(['3', '10', '11'])
})

it('marks a text as answered only once its new copy is saved', async () => {
  await open([edit('one'), edit('two')])
  expect(mocks.state.settings).toEqual({
    wslMoveKeptEditsAnswered: ['id-one', 'id-two'],
    draftsSavedBefore: 2
  })
})

it('does not open a text twice when the first answer could not be saved', async () => {
  mocks.disk.isFull = true
  await expect(open([edit('one')])).rejects.toThrow('disk full')
  mocks.state.openFiles = [{ id: 'recovered', filePath: '/home/dev/app/a (recovered).txt' }]
  mocks.state.editorDrafts = { recovered: 'one' }
  mocks.disk.isFull = false
  expect(await open([edit('one')])).toMatchObject({ failed: 0 })
  expect(mocks.opened).toEqual(['one'])
  expect(mocks.state.settings).toMatchObject({ wslMoveKeptEditsAnswered: ['id-one'] })
})

it('still offers a text that failed to open when another file here holds the same text', async () => {
  mocks.refused.add('same')
  await open([edit('same')])
  mocks.state.openFiles = [{ ...edit('same').file, id: 'tab', filePath: '/home/dev/app/b.txt' }]
  mocks.state.editorDrafts = { tab: 'same' }
  expect(await offered(edit('same'))).toEqual(['same'])
})

it('still offers a text when the tab holding it is the same path on another host', async () => {
  mocks.state.openFiles = [
    { ...edit('same', { runtimeEnvironmentId: 'other server' }).file, id: 'server' },
    { ...edit('same', { externalSshTargetId: 'box' }).file, id: 'ssh' }
  ]
  mocks.state.editorDrafts = { server: 'same', ssh: 'same' }
  expect(await offered(edit('same'))).toEqual(['same'])
})

it('opens a text in its moved workspace, also another host’s file, and in the current one when that is gone', async () => {
  mocks.state.repos = [{ id: 'app', displayName: 'Shop' }]
  await open([
    edit('own'),
    edit('ssh', { runtimeEnvironmentId: undefined, externalSshTargetId: 'box' }),
    edit('stayed', { worktreeId: 'app::\\\\nas\\app' })
  ])
  expect(mocks.openedIn).toEqual([hostRow, hostRow, undefined])
  expect(mocks.recoveredFrom).toEqual([undefined, undefined, 'Shop'])
})

it('opens nothing that was handed over since it was offered, and nothing at all when it cannot tell', async () => {
  const edits = Array.from({ length: 11 }, (_, index) => edit(`${index}`))
  mocks.handedOver.add('id-0')
  expect(await open(edits)).toEqual({ failed: 0, handedOver: 1 })
  expect(mocks.opened).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])

  mocks.opened = []
  const listKeptEdits = async () => {
    throw new Error('journal unreadable')
  }
  vi.stubGlobal('window', { api: { wslMove: { listKeptEdits } } })
  await expect(openKeptEdits([edit('one')])).rejects.toThrow('journal unreadable')
  expect(mocks.opened).toEqual([])
})
