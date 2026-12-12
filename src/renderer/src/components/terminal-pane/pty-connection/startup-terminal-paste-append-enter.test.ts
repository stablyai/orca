import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindDeferredColdRestoreAndSnapshot } from './deferred-cold-restore-and-snapshot'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { bindLiveDataCallback } from './output/live-data-callback'
import { bindRendererOrderedSequence } from './output/renderer-ordered-sequence'
import { bindHiddenOutputRestoreChunk } from './output-restore/hidden-output-restore-chunk'
import { bindStartupDraftPaste } from './startup/startup-draft-paste'

function createStartupPasteSession(appendEnter?: boolean) {
  const pastedTexts: string[] = []
  const sentInputs: { data: string; kind: string | undefined }[] = []
  const terminalOptions: { ignoreBracketedPasteMode: boolean | undefined } = {
    ignoreBracketedPasteMode: false
  }
  const terminal = {
    modes: {
      bracketedPasteMode: false
    },
    options: terminalOptions,
    write: (_data: string, callback?: () => void) => {
      callback?.()
    },
    input: vi.fn((text: string) => {
      pastedTexts.push(text)
    }),
    paste: vi.fn((text: string) => {
      pastedTexts.push(text)
    })
  }
  const transport = {
    getPtyId: () => 'pty-1',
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

    session.dataCallback('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(100)

    expect(pastedTexts).toEqual(['echo hello'])
    expect(sentInputs).toEqual([])
    expect(session.pendingStartupCommand).toBeNull()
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
