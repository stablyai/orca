// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { stageClientFilesForAgent } from '@/runtime/files/imports/agent-file-staging'

type Staging = Awaited<ReturnType<typeof stageClientFilesForAgent>>

const mocks = vi.hoisted(() => ({ stage: vi.fn(), message: vi.fn() }))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), loading: vi.fn(), dismiss: vi.fn(), message: mocks.message }
}))
vi.mock('@/runtime/files/imports/agent-file-staging', () => ({
  resolveAgentStagingWorktreePath: () => '/home/me/repo',
  stageClientFilesForAgent: mocks.stage
}))

import { captureNativeTerminalFileDrop } from './terminal-native-file-drop-destination'
import type { ConnectPanePtySession } from '../../pty-connection/connect-pane-pty-session'
import { installTerminalInputActivity } from '../../pty-connection/input/terminal-input-activity'
import { recordTerminalUserInputForLeaf } from '../terminal-input-activity'
import { pasteTerminalPaneMenuClipboard } from '../paste/terminal-pane-menu-paste'
import { runTerminalPtyInputTransaction } from '@/lib/terminal/input/terminal-pty-input-transaction'
import { getTerminalPaneSplitMountLeaseTabIds } from '../../layout/split/terminal-pane-split-request-routing'

const TAB_ID = 'tab-1'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'

function openRemotePane() {
  const sent: string[] = []
  const pane = { id: 1, leafId: LEAF_ID }
  const transport = {
    getPtyId: (): string | null => 'remote:env-1@@pty-1',
    isConnected: () => true,
    getExecutionHostId: () => 'runtime:env-1',
    getPtyIncarnationId: (): string | null => 'process-1',
    sendInput: (data: string): boolean | Promise<boolean> => sent.push(data) > 0
  }
  const drop = (...names: string[]) => {
    const upload = Promise.withResolvers<Staging>()
    mocks.stage.mockReturnValueOnce(upload.promise)
    const fakes = {
      manager: { getPanes: () => [pane] },
      paneTransports: new Map([[pane.id, transport]]),
      worktreeId: 'wt-1',
      tabId: TAB_ID,
      cwd: undefined,
      pane
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drop only reads the pane and transport members faked above.
    const delivered = captureNativeTerminalFileDrop(fakes as never)(
      names.map((name) => `/Users/me/${name}`)
    )
    return async () => {
      const staged = names.map((name) => ({
        sourcePath: `/Users/me/${name}`,
        hostPath: `/drops/${name}`
      }))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drop only reads hostPath from staged files.
      upload.resolve({ staged, skipped: [], failed: [] } as never)
      await delivered
    }
  }
  return { sent, drop, transport }
}

/** Sends data the way xterm reports a key or a click, through the pane's real input classifier. */
function connectInput(transport: ReturnType<typeof openRemotePane>['transport']) {
  let onUserInput = (): void => {}
  let onData = (_data: string): void => {}
  const session = {
    disposed: false,
    cacheKey: `${TAB_ID}:${LEAF_ID}`,
    deps: { tabId: TAB_ID },
    transport,
    pane: {
      leafId: LEAF_ID,
      terminal: {
        onData: (listener: typeof onData) => {
          onData = listener
          return { dispose: () => {} }
        },
        _core: {
          coreService: {
            onUserInput: (listener: typeof onUserInput) => {
              onUserInput = listener
              return { dispose: () => {} }
            }
          }
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: input activity only reads the members faked above.
  installTerminalInputActivity(session as unknown as ConnectPanePtySession)
  return async (data: string) => {
    vi.advanceTimersByTime(1)
    onUserInput()
    onData(data)
    await Promise.resolve()
    vi.advanceTimersByTime(1)
  }
}

function type(): void {
  vi.advanceTimersByTime(1)
  recordTerminalUserInputForLeaf(TAB_ID, LEAF_ID)
  vi.advanceTimersByTime(1)
}

// One clock for the file: the store ignores input stamps older than the last one.
beforeAll(() => {
  vi.useFakeTimers({ now: 1_000 })
})

beforeEach(() => {
  mocks.message.mockClear()
})

afterAll(() => {
  vi.useRealTimers()
})

it('pastes every overlapping upload, whichever ends first, while nothing is typed', async () => {
  const { sent, drop } = openRemotePane()
  type()
  const finishFirst = drop('a.txt')
  vi.advanceTimersByTime(1)
  const finishSecond = drop('b.txt')
  vi.advanceTimersByTime(1)
  await finishSecond()
  vi.advanceTimersByTime(1)
  await finishFirst()
  expect(sent).toEqual(['/drops/b.txt ', '/drops/a.txt '])
  expect(mocks.message).not.toHaveBeenCalled()
})

it('never writes into a draft typed during the upload, even after a later drop pasted', async () => {
  const { sent, drop } = openRemotePane()
  const finishFirst = drop('a.txt')
  type()
  const finishSecond = drop('b.txt')
  await finishSecond()
  await finishFirst()
  expect(sent).toEqual(['/drops/b.txt '])
  expect(mocks.message).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ description: '/drops/a.txt' })
  )
})

it('pastes once the text typed during the upload was sent, but not into a new draft', async () => {
  const { sent, drop, transport } = openRemotePane()
  const input = connectInput(transport)
  const finishSent = drop('a.txt')
  await input('h')
  await input('\r')
  await finishSent()
  expect(sent).toEqual(['/drops/a.txt '])

  const finishDraft = drop('b.txt')
  await input('\r')
  await input('h')
  await finishDraft()
  const finishMultiline = drop('c.txt')
  await input('\u001b[200~two\\\u001b[201~')
  await input('\u001b[<0;3;3M')
  await input('\r')
  await finishMultiline()
  expect(sent).toEqual(['/drops/a.txt '])
})

it('stops before the next path once the user types behind one held by a reconnect', async () => {
  const { sent, drop, transport } = openRemotePane()
  const reconnected = Promise.withResolvers<boolean>()
  transport.sendInput = (data) => {
    sent.push(data)
    return reconnected.promise
  }
  const delivered = drop('a.txt', 'b.txt')()
  await vi.waitFor(() => expect(sent).toEqual(['/drops/a.txt ']))
  type()
  reconnected.resolve(true)
  await delivered
  expect(sent).toEqual(['/drops/a.txt '])
  expect(mocks.message).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ description: '/drops/b.txt' })
  )
})

it('follows its process to a renamed PTY, never another process under the same name', async () => {
  const renamed = openRemotePane()
  const finishRenamed = renamed.drop('a.txt')
  renamed.transport.getPtyId = () => 'remote:env-1@@pty-2'
  await finishRenamed()
  expect(renamed.sent).toEqual(['/drops/a.txt '])

  const replaced = openRemotePane()
  const finishReplaced = replaced.drop('b.txt')
  replaced.transport.getPtyIncarnationId = () => 'process-2'
  await finishReplaced()
  expect(replaced.sent).toEqual([])
})

it('keeps a hidden pane mounted for its upload', async () => {
  const { drop } = openRemotePane()
  const finish = drop('a.txt')
  expect([...getTerminalPaneSplitMountLeaseTabIds()]).toEqual([TAB_ID])
  await finish()
  expect([...getTerminalPaneSplitMountLeaseTabIds()]).toEqual([])
})

function openScreenshotPane() {
  const { sent, transport } = openRemotePane()
  const input = connectInput(transport)
  const terminal = {
    modes: { bracketedPasteMode: true },
    focus: () => {},
    input: (data: string) => {
      sent.push(data)
      void input(data)
    }
  }
  const pane = { id: 1, leafId: LEAF_ID, container: document.createElement('div'), terminal }
  const saveClipboardImageAsTempFile = vi.fn<() => Promise<string>>()
  const readClipboardPasteContent = async () => ({
    text: '',
    filePaths: [],
    linkHtml: '',
    hasImage: true
  })
  vi.stubGlobal('api', { ui: { readClipboardPasteContent, saveClipboardImageAsTempFile } })
  const context = {
    managerRef: { current: { getPanes: () => [pane] } },
    paneTransportsRef: { current: new Map([[pane.id, transport]]) },
    tabId: TAB_ID,
    worktreeId: 'wt-1',
    forceBracketedMultilineTextPaste: false,
    onPasteError: () => {}
  }
  const paste = (path: string, duringUpload?: () => void) => {
    const upload = Promise.withResolvers<string>()
    saveClipboardImageAsTempFile.mockImplementationOnce(() => {
      duringUpload?.()
      return upload.promise
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paste only reads the pane and transport members faked above.
    const pasted = pasteTerminalPaneMenuClipboard(context as never, pane as never, 'context-menu')
    return async () => {
      vi.advanceTimersByTime(1)
      upload.resolve(path)
      await pasted
      vi.advanceTimersByTime(1)
    }
  }
  return { sent, transport, input, paste }
}

it.for(['keeps', 'replaces'])(
  'handles a queued screenshot when the pane %s its first bound process',
  async (action, { onTestFinished }) => {
    const { sent, transport, paste } = openScreenshotPane()
    const runtime = await import('../paste/terminal-paste-runtime')
    const owner = vi
      .spyOn(runtime, 'resolveTerminalPasteRuntimeEnvironmentId')
      .mockReturnValueOnce('env-1')
    onTestFinished(() => owner.mockRestore())
    transport.getPtyId = () => null
    transport.getPtyIncarnationId = () => null
    const ptyId = 'remote:env-1@@pty-1'
    const blocker = Promise.withResolvers<void>()
    const earlier = runTerminalPtyInputTransaction(ptyId, () => blocker.promise)
    const pasted = paste('/tmp/first.png', () => {
      transport.getPtyId = () => ptyId
      transport.getPtyIncarnationId = () => 'process-1'
    })()
    await vi.advanceTimersByTimeAsync(0)
    if (action === 'replaces') {
      transport.getPtyIncarnationId = () => 'process-2'
    }
    blocker.resolve()
    await Promise.all([earlier, pasted])
    if (action === 'replaces') {
      expect(sent).toEqual([])
      expect(mocks.message).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ description: '/tmp/first.png' })
      )
      return
    }
    expect(sent).toEqual(['\u001b[200~/tmp/first.png\u001b[201~'])
    expect(mocks.message).not.toHaveBeenCalled()
  }
)

it('reports a screenshot when the same PTY hosts a new process during upload', async () => {
  const { sent, transport, paste } = openScreenshotPane()
  const finishReplacement = paste('/tmp/replaced.png', () => {
    transport.getPtyIncarnationId = () => 'process-2'
  })
  await finishReplacement()
  expect(sent).toEqual([])
  expect(mocks.message).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ description: '/tmp/replaced.png' })
  )
})

it('reports a screenshot when the process changes while queued behind another PTY transaction', async () => {
  const { sent, transport, paste } = openScreenshotPane()
  const blocker = Promise.withResolvers<void>()
  const earlier = runTerminalPtyInputTransaction(transport.getPtyId(), () => blocker.promise)
  const pasted = paste('/tmp/queued.png')()
  // Let the upload and paste planning finish while the earlier transaction still owns the PTY.
  await vi.advanceTimersByTimeAsync(0)
  transport.getPtyIncarnationId = () => 'process-2'
  blocker.resolve()
  await Promise.all([earlier, pasted])
  expect(sent).toEqual([])
  expect(mocks.message).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ description: '/tmp/queued.png' })
  )
})

it('pastes overlapping screenshots, but never into a draft typed during the upload', async () => {
  const { sent, input, paste } = openScreenshotPane()
  const finishFirst = paste('/tmp/a.png')
  const finishSecond = paste('/tmp/b.png')
  await finishSecond()
  await finishFirst()
  expect(sent).toEqual(['\u001b[200~/tmp/b.png\u001b[201~', '\u001b[200~/tmp/a.png\u001b[201~'])
  expect(mocks.message).not.toHaveBeenCalled()

  const finishTyped = paste('/tmp/c.png')
  await input('h')
  await finishTyped()
  expect(sent).toHaveLength(2)
  expect(mocks.message).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ description: '/tmp/c.png' })
  )
})
