import { beforeEach, expect, it, vi } from 'vitest'
import type { WslMoveKeptEdit } from '../../../../shared/wsl-move/wsl-move-kept-edit'
import { keptEditsToOffer, openKeptEdits } from './wsl-move-kept-edits-offer'

const ENV = 'wsl:Ubuntu'
const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  const opened: string[] = []
  const disk = { isFull: false, drafts: 0 }
  return { state, read: vi.fn(), refused: new Set<string>(), opened, connected: true, disk }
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
vi.mock('@/components/editor/model-lifetime/retention/closed-unsaved-files-toast', () => ({
  reopenClosedUnsavedFiles: async (files: { content: string }[]) => {
    mocks.opened.push(...files.map(({ content }) => content))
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

beforeEach(() => {
  mocks.connected = true
  mocks.refused.clear()
  mocks.opened = []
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
  mocks.state.openFiles = [{ id: 'tab' }]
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

it('asks no host that is not connected, and offers without asking when there is none to ask', async () => {
  mocks.connected = false
  const onSsh = edit('ssh', { runtimeEnvironmentId: undefined, externalSshTargetId: 'box' })
  expect(await offered(edit('waits'), onSsh)).toEqual(['ssh'])
  mocks.state.runtimeEnvironments = []
  expect(await offered(edit('host removed'))).toEqual(['host removed'])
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
  expect(await openKeptEdits(edits)).toBe(false)
  expect(mocks.opened).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
  expect(await offered(...edits)).toEqual(['3', '10', '11'])
})

it('marks a text as answered only once its new copy is saved', async () => {
  await openKeptEdits([edit('one'), edit('two')])
  expect(mocks.state.settings).toEqual({
    wslMoveKeptEditsAnswered: ['id-one', 'id-two'],
    draftsSavedBefore: 2
  })
})

it('does not open a text twice when the first answer could not be saved', async () => {
  mocks.disk.isFull = true
  await expect(openKeptEdits([edit('one')])).rejects.toThrow('disk full')
  mocks.state.openFiles = [{ id: 'recovered' }]
  mocks.state.editorDrafts = { recovered: 'one' }
  mocks.disk.isFull = false
  expect(await openKeptEdits([edit('one')])).toBe(true)
  expect(mocks.opened).toEqual(['one'])
  expect(mocks.state.settings).toMatchObject({ wslMoveKeptEditsAnswered: ['id-one'] })
})
