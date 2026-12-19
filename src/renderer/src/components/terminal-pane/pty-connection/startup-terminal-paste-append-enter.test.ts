import { Terminal } from '@xterm/xterm'
import { pasteTextIntoTerminalPane } from '../input/paste/terminal-pane-paste-dispatch'
import { installTerminalInputActivity } from './input/terminal-input-activity'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { bindDeferredColdRestoreAndSnapshot } from './deferred-cold-restore-and-snapshot'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { bindLiveDataCallback } from './output/live-data-callback'
import { bindRendererOrderedSequence } from './output/renderer-ordered-sequence'
import { bindHiddenOutputRestoreChunk } from './output-restore/hidden-output-restore-chunk'
import { bindStartupDraftPaste } from './startup/startup-draft-paste'

function createStartupPasteSession(appendEnter?: boolean, ptyId = 'pty-1') {
  const pastedTexts: string[] = []
  const sentInputs: { data: string; kind: string | undefined }[] = []
  const terminal = new Terminal({ allowProposedApi: true })
  onTestFinished(() => terminal.dispose())
  // Without a DOM, supply only the textarea xterm clears after firing onUserInput and onData.
  Object.defineProperty(Reflect.get(terminal, '_core'), 'textarea', { value: { value: '' } })
  terminal.onData((text) => pastedTexts.push(text))
  terminal.write = (_data, callback) => callback?.()
  const transport = {
    getPtyId: () => ptyId,
    isHoldingInput: () => false,
    sendInput: vi.fn((data: string, kind?: string) => {
      sentInputs.push({ data, kind })
      return true
    })
  }
  const pane = {
    id: 1,
    leafId: 'leaf-1',
    terminal
  }
  const paneTransportsRef = { current: new Map([[pane.id, transport]]) }
  const releaseUnattemptedStartupDraftPasteDelivery = vi.fn()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests startup terminal-paste delivery on the bound session bag.
  const session = {
    pane,
    cacheKey: 'tab-1:leaf-1',
    disposed: false,
    transport,
    transportStreamGeneration: 1,
    isNativeWindowsConpty: true,
    shouldDeliverStartupViaTerminalPaste: true,
    paneStartup: {
      command: 'echo hello',
      delivery: 'terminal-paste' as const,
      ...(appendEnter !== undefined ? { appendEnter } : {})
    },
    startupInjectTimer: null,
    replayPayloadGeneration: 0,
    deferredReattachLiveData: null,
    mainSideEffectAuthority: true,
    agentCompletionCoordinator: { observeOutputActivity: vi.fn() },
    resetHiddenOutputRestoreIfPtyChanged: vi.fn(),
    observeLiveMode2031Chunk: vi.fn(),
    syncHiddenRendererPtyDelivery: vi.fn(),
    metaAfterConsumingCurrentChars: (meta: unknown) => meta,
    shouldSkipHiddenRendererOutput: () => false,
    admitStreamBytes: (data: string) => data,
    writePtyOutputToXterm: vi.fn(),
    deps: {
      isVisibleRef: { current: false },
      tabId: 'tab-1',
      worktreeId: 'repo::/wt',
      paneTransportsRef
    },
    releaseUnattemptedStartupDraftPasteDelivery
  } as unknown as ConnectPanePtySession

  installTerminalInputActivity(session)
  session.recordTerminalInputForHibernation = vi.fn()
  bindStartupDraftPaste(session)
  bindDeferredColdRestoreAndSnapshot(session)
  bindHiddenOutputRestoreChunk(session)
  bindRendererOrderedSequence(session)
  bindLiveDataCallback(session)
  return {
    session,
    pastedTexts,
    sentInputs,
    releaseUnattemptedStartupDraftPasteDelivery
  }
}

describe('startup terminal-paste Append Enter behavior', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('inserts exactly once after the line editor is ready, not during a pause in startup output', async () => {
    const { session, pastedTexts, sentInputs } = createStartupPasteSession(false)

    const completed = vi.spyOn(session, 'armStartupDraftReadinessObservation')
    session.dataCallback('Loading profile...\r\n')
    await vi.advanceTimersByTimeAsync(500)
    expect(pastedTexts).toEqual([])
    expect(sentInputs).toEqual([])

    session.dataCallback('\x1b[?2004h\x1b[?2004l')
    await vi.advanceTimersByTimeAsync(500)
    expect(pastedTexts).toEqual([])

    session.dataCallback('\x1b[?2004h')
    session.transportStreamGeneration += 1
    session.dataCallback('\x1b]133;A\x07custom prompt ')
    await vi.advanceTimersByTimeAsync(500)
    expect(pastedTexts).toEqual([])

    session.dataCallback('\x1b]133;')
    session.dataCallback('B\x07')
    await vi.advanceTimersByTimeAsync(100)
    expect(pastedTexts).toEqual(['echo hello'])
    expect(completed).toHaveBeenCalledTimes(1)
    expect(session.releaseUnattemptedStartupDraftPasteDelivery).not.toHaveBeenCalled()

    session.dataCallback('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(100)

    expect(pastedTexts).toEqual(['echo hello'])
    expect(sentInputs).toEqual([])
    expect(session.pendingStartupCommand).toBeNull()
  })

  it('cancels insertion when the user types while prompt parsing is pending', async () => {
    const { session, pastedTexts, sentInputs } = createStartupPasteSession(false)
    const terminal = session.pane.terminal
    terminal.write = (_data, callback) => {
      terminal.input('x', true)
      callback?.()
    }
    session.dataCallback('PS C:\\> ')
    await vi.advanceTimersByTimeAsync(100)
    expect(pastedTexts).toEqual(['x'])
    expect(sentInputs).toEqual([])
    expect(session.pendingStartupCommand).toBeNull()
  })

  it('keeps genuine input when paste planning has started but xterm has not received the command', async () => {
    const { session, pastedTexts, sentInputs } = createStartupPasteSession(false)
    session.dataCallback('PS C:\\> ')
    vi.advanceTimersByTime(100)
    await Promise.resolve()
    expect(session.pendingStartupCommand?.insertReadiness?.attempted).toBe(true)
    session.pane.terminal.input('x', true)
    await vi.advanceTimersByTimeAsync(100)
    expect(pastedTexts).toEqual(['x'])
    expect(sentInputs).toEqual([])
    expect(session.pendingStartupCommand).toBeNull()
  })

  it('cancels only the target draft before the first chunk of a user paste', async () => {
    vi.useRealTimers()
    const { session, pastedTexts } = createStartupPasteSession(false)
    const other = createStartupPasteSession(false, 'pty-2').session
    const text = 'x'.repeat(65 * 1024)
    const chunks: string[] = []
    session.transport.sendInputAccepted = (data) => {
      expect(session.pendingStartupCommand).toBeNull()
      chunks.push(data)
      return Promise.resolve(true)
    }

    const result = await pasteTextIntoTerminalPane({
      pane: session.pane,
      text,
      source: 'keyboard',
      ptyId: session.transport.getPtyId(),
      transport: session.transport,
      runtime: { platform: 'win32', runtimeKey: 'local', kind: 'local', isWindowsConpty: true },
      inputKind: 'driving',
      isTargetCurrent: () => true,
      canContinue: () => true
    })

    expect(result.status).toBe('pasted')
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join('')).toBe(text)
    expect(other.pendingStartupCommand?.command).toBe('echo hello')

    vi.useFakeTimers()
    session.dataCallback('PS C:\\> ')
    await vi.advanceTimersByTimeAsync(100)
    expect(pastedTexts).toEqual([])
  })

  it('submits a later agent resume after an insert-only quick command', async () => {
    const { session, pastedTexts, sentInputs } = createStartupPasteSession(false)
    session.dataCallback('PS C:\\> ')
    await vi.advanceTimersByTimeAsync(100)

    session.pendingStartupCommand = { command: 'codex resume test-session' }
    session.schedulePendingStartupCommandDelivery()
    await vi.advanceTimersByTimeAsync(100)

    expect(pastedTexts).toEqual(['echo hello', 'codex resume test-session'])
    expect(sentInputs).toEqual([{ data: '\r', kind: 'launch' }])
  })

  it('pastes the command and submits with CR when appendEnter is omitted or true', async () => {
    for (const appendEnter of [undefined, true]) {
      const { session, pastedTexts, sentInputs } = createStartupPasteSession(appendEnter)

      session.schedulePendingStartupCommandDelivery()
      await vi.advanceTimersByTimeAsync(100)

      expect(pastedTexts).toEqual(['echo hello'])
      expect(sentInputs).toEqual([{ data: '\r', kind: 'launch' }])
      expect(session.pendingStartupCommand).toBeNull()
    }
  })
})
