import { describe, expect, it } from 'vitest'
import {
  ClaudeTerminalSessionNameSync,
  type ClaudeTerminalSessionNameSyncDeps
} from './claude-terminal-session-name-sync'
import { HeadlessEmulator } from '../daemon/emulation/headless-emulator'
import type { PtyProviderBufferSnapshot } from '../providers/pty/provider-contract'
import { readComposerTypedTextFromProviderSnapshot } from './construction/orca-runtime-claude-session-name-sync'
import {
  claudeTitleShowsName,
  latestClaudeCustomTitle,
  normalizeClaudeSessionName,
  verifyClaudeRenameDraft
} from '../claude/transcripts/claude-terminal-session-name'

const LEAF = '11111111-1111-4111-8111-111111111111'
const OTHER_LEAF = '22222222-2222-4222-8222-222222222222'
const PANE = `tab-1:${LEAF}`

function harness(overrides: Partial<ClaudeTerminalSessionNameSyncDeps> = {}) {
  let customTitle: string | null = null
  let composerText: string | null = ''
  const sent: string[] = []
  const renamed: string[] = []
  let sync: ClaudeTerminalSessionNameSync
  const deps: ClaudeTerminalSessionNameSyncDeps = {
    isEnabled: () => true,
    listRows: () => [{ paneKey: PANE, agentType: 'claude' }],
    readTranscriptPath: () => '/t.jsonl',
    getHandle: () => 'handle-1',
    waitForEmptyComposer: async () => true,
    readComposerDraft: async () => composerText,
    sendCommand: async (_handle, text, _signal, beforeEachWrite) => {
      // The paste, then Enter, each behind the write check.
      await beforeEachWrite()
      composerText = text
      await beforeEachWrite()
      composerText = ''
      sent.push(text)
      // Claude records the rename, then retitles its window.
      customTitle = text.replace('/rename ', '')
      sync.observeTitle(PANE, customTitle)
    },
    renameTab: async (_handle, name) => {
      renamed.push(name)
      // The host's renameTerminal reports the rename back, as it does for every source.
      sync.tabRenamed('tab-1', name)
    },
    readCustomTitle: async () => customTitle,
    ...overrides
  }
  sync = new ClaudeTerminalSessionNameSync(deps)
  return {
    sync,
    sent,
    renamed,
    claudeRenames: (name: string) => {
      customTitle = name
      sync.observeTitle(PANE, name)
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('ClaudeTerminalSessionNameSync', () => {
  it('sends /rename for a tab rename without renaming the tab back', async () => {
    const { sync, sent, renamed } = harness()
    sync.tabRenamed('tab-1', '  fix   login ')
    await flushMicrotasks()
    sync.tabRenamed('tab-1', 'fix login')
    await flushMicrotasks()
    expect(sent).toEqual(['/rename fix login'])
    expect(renamed).toEqual([])
  })

  it('names the tab after a /rename typed in Claude, without sending it back', async () => {
    const { claudeRenames, sent, renamed } = harness()
    claudeRenames('payments refactor')
    await flushMicrotasks()
    expect(renamed).toEqual(['payments refactor'])
    expect(sent).toEqual([])
  })

  it('ignores Claude titles its transcript never recorded as a rename', async () => {
    const { sync, renamed } = harness({ readCustomTitle: async () => 'older name' })
    sync.observeTitle(PANE, 'Login bug')
    await flushMicrotasks()
    expect(renamed).toEqual([])
  })

  it('confirms a title at the next turn change even when the turn arrives during the first read or switches transcripts', async () => {
    let finishFirstRead: (() => void) | undefined
    let firstCall = true
    let transcriptPath = '/old.jsonl'
    const { sync, renamed } = harness({
      readTranscriptPath: () => transcriptPath,
      readCustomTitle: (path) => {
        if (firstCall) {
          firstCall = false
          return new Promise((resolve) => {
            finishFirstRead = () => resolve(null)
          })
        }
        return Promise.resolve(path === '/new.jsonl' ? 'early name' : null)
      }
    })
    sync.observeTitle(PANE, 'early name')
    transcriptPath = '/new.jsonl'
    sync.observeTurnChange(PANE)
    await flushMicrotasks()
    finishFirstRead?.()
    await flushMicrotasks()
    expect(renamed).toEqual(['early name'])
  })

  it('does not let an unconfirmed Claude title override a newer tab rename at the next turn', async () => {
    let recorded: string | null = null
    let holdComposer = true
    let releaseComposer: (() => void) | undefined
    const { sync, sent, renamed } = harness({
      readCustomTitle: async () => recorded,
      waitForEmptyComposer: () =>
        holdComposer
          ? new Promise((resolve) => {
              releaseComposer = () => resolve(true)
            })
          : Promise.resolve(true)
    })
    sync.observeTitle(PANE, '✳ stale claude')
    await flushMicrotasks()
    sync.tabRenamed('tab-1', 'user override')
    recorded = 'stale claude'
    sync.observeTurnChange(PANE)
    await flushMicrotasks()
    expect(renamed).toEqual([])
    holdComposer = false
    releaseComposer?.()
    await flushMicrotasks()
    expect(sent).toEqual(['/rename user override'])
  })

  it('leaves a tab with several Claude panes alone', async () => {
    const { sync, sent, claudeRenames, renamed } = harness({
      listRows: () => [
        { paneKey: PANE, agentType: 'claude' },
        { paneKey: `tab-1:${OTHER_LEAF}`, agentType: 'claude' }
      ]
    })
    sync.tabRenamed('tab-1', 'shared')
    claudeRenames('one of two')
    await flushMicrotasks()
    expect(sent).toEqual([])
    expect(renamed).toEqual([])
  })

  it('sends only the newest name once the composer frees up', async () => {
    const waits: (() => void)[] = []
    const { sync, sent } = harness({
      waitForEmptyComposer: (_handle, signal) =>
        new Promise((resolve) => {
          waits.push(() => resolve(!signal.aborted))
        })
    })
    sync.tabRenamed('tab-1', 'first')
    sync.tabRenamed('tab-1', 'second')
    for (const release of waits) {
      release()
    }
    await flushMicrotasks()
    expect(sent).toEqual(['/rename second'])
  })

  it('lets a /rename typed in Claude win over a tab rename still waiting for the composer', async () => {
    const { sync, claudeRenames, renamed, sent } = harness({
      waitForEmptyComposer: (_handle, signal) =>
        new Promise((resolve) => signal.addEventListener('abort', () => resolve(false)))
    })
    sync.tabRenamed('tab-1', 'from orca')
    claudeRenames('from claude')
    await flushMicrotasks()
    expect(renamed).toEqual(['from claude'])
    expect(sent).toEqual([])
  })

  it('names the tab once across spinner frames of one title', async () => {
    const { sync, renamed } = harness({ readCustomTitle: async () => 'spun' })
    for (const frame of ['⠂ spun', '⠐ spun', '✳ spun']) {
      sync.observeTitle(PANE, frame)
    }
    await flushMicrotasks()
    expect(renamed).toEqual(['spun'])
  })

  it('retries a name whose /rename was not delivered', async () => {
    let failFirst = true
    const sent: string[] = []
    const { sync } = harness({
      sendCommand: async (_handle, text) => {
        if (failFirst) {
          failFirst = false
          throw new Error('agent_not_in_foreground')
        }
        sent.push(text)
      }
    })
    sync.tabRenamed('tab-1', 'again')
    await flushMicrotasks()
    sync.tabRenamed('tab-1', 'again')
    await flushMicrotasks()
    expect(sent).toEqual(['/rename again'])
  })

  it('names the tab once the transcript catches up with a second rename', async () => {
    let recorded: string | null = 'first'
    const { sync, renamed } = harness({ readCustomTitle: async () => recorded })
    sync.observeTitle(PANE, '✳ first')
    await flushMicrotasks()
    sync.observeTitle(PANE, '✳ second')
    await flushMicrotasks()
    recorded = 'second'
    sync.observeTitle(PANE, '⠂ second')
    sync.observeTurnChange(PANE)
    await flushMicrotasks()
    expect(renamed).toEqual(['first', 'second'])
  })

  it('drops a queued rename when sync is turned off or a second Claude pane joins', async () => {
    let enabled = true
    let rows = [{ paneKey: PANE, agentType: 'claude' as const }]
    const waits: (() => void)[] = []
    const { sync, sent } = harness({
      isEnabled: () => enabled,
      listRows: () => rows,
      waitForEmptyComposer: () => new Promise((resolve) => waits.push(() => resolve(true)))
    })
    sync.tabRenamed('tab-1', 'while busy')
    enabled = false
    waits.shift()?.()
    await flushMicrotasks()
    enabled = true
    sync.tabRenamed('tab-1', 'joined')
    rows = [...rows, { paneKey: `tab-1:${OTHER_LEAF}`, agentType: 'claude' }]
    waits.shift()?.()
    await flushMicrotasks()
    expect(sent).toEqual([])
  })

  it('drops a rename that goes stale at the write boundary', async () => {
    let enabled = true
    const written: string[] = []
    const { sync } = harness({
      isEnabled: () => enabled,
      sendCommand: async (_handle, text, _signal, beforeEachWrite) => {
        enabled = false
        await beforeEachWrite()
        written.push(text)
      }
    })
    sync.tabRenamed('tab-1', 'late')
    await flushMicrotasks()
    expect(written).toEqual([])
  })

  it('drops a Claude confirmation that a tab rename overtook during the transcript read', async () => {
    let finishRead: (() => void) | undefined
    const sent: string[] = []
    const { sync, renamed } = harness({
      readCustomTitle: () => new Promise((resolve) => (finishRead = () => resolve('old'))),
      sendCommand: async (_handle, text) => {
        sent.push(text)
      }
    })
    sync.observeTitle(PANE, '✳ old')
    sync.tabRenamed('tab-1', 'newer')
    finishRead?.()
    await flushMicrotasks()
    expect(renamed).toEqual([])
    expect(sent).toEqual(['/rename newer'])
  })

  it('retries a failed tab rename unless a newer Claude title arrived in flight', async () => {
    let failFirst = true
    let markEnteredStaleRename!: () => void
    const enteredStaleRename = new Promise<void>((resolve) => {
      markEnteredStaleRename = resolve
    })
    let rejectStaleRename: ((reason?: unknown) => void) | undefined
    let recordedTitle: string | null = 'from claude'
    const renamed: string[] = []
    const { sync } = harness({
      readCustomTitle: async () => recordedTitle,
      renameTab: (_handle, name) => {
        if (failFirst) {
          failFirst = false
          return Promise.reject(new Error('terminal_handle_stale'))
        }
        if (name === 'stale a') {
          markEnteredStaleRename()
          return new Promise<void>((_resolve, reject) => {
            rejectStaleRename = reject
          })
        }
        renamed.push(name)
        return Promise.resolve()
      }
    })
    sync.observeTitle(PANE, '✳ from claude')
    await flushMicrotasks()
    expect(renamed).toEqual([])
    sync.observeTurnChange(PANE)
    await flushMicrotasks()
    expect(renamed).toEqual(['from claude'])

    recordedTitle = 'stale a'
    sync.observeTitle(PANE, '✳ stale a')
    await enteredStaleRename
    recordedTitle = null
    sync.observeTitle(PANE, '✳ newer b')
    await flushMicrotasks()
    rejectStaleRename?.(new Error('terminal_handle_stale'))
    await flushMicrotasks()
    recordedTitle = 'newer b'
    sync.observeTurnChange(PANE)
    await flushMicrotasks()
    expect(renamed).toEqual(['from claude', 'newer b'])
  })

  it('drops an older rename superseded before or during the pre-paste draft read', async () => {
    const written: string[] = []
    let releaseDraftRead: (() => void) | undefined
    let holdFirstDraftRead = true
    let composerText = ''
    const { sync } = harness({
      readComposerDraft: async () => {
        if (holdFirstDraftRead) {
          holdFirstDraftRead = false
          await new Promise<void>((resolve) => (releaseDraftRead = resolve))
        }
        return composerText
      },
      sendCommand: async (_handle, text, _signal, beforeEachWrite) => {
        await beforeEachWrite()
        composerText = text
        await beforeEachWrite()
        composerText = ''
        written.push(text)
      }
    })
    sync.tabRenamed('tab-1', 'older')
    await flushMicrotasks()
    sync.tabRenamed('tab-1', 'newer')
    await flushMicrotasks()
    releaseDraftRead?.()
    await flushMicrotasks()
    expect(written).toEqual(['/rename newer'])
  })

  it('waits for the composer again within the original hold window when the user starts typing before the paste', async () => {
    let nowMs = 1_000
    let retryWaitEntered = false
    let markRetryWait!: () => void
    const enteredRetryWait = new Promise<void>((resolve) => {
      markRetryWait = resolve
    })
    let releaseRetryWait!: () => void
    const drafts: (string | null)[] = ['typing', '', '/rename retried', 'typing']
    const { sync, sent } = harness({
      now: () => nowMs,
      waitForEmptyComposer: async (_handle, _signal, holdMs = 0) => {
        if (nowMs === 1_000 + 4 * 60_000 && !retryWaitEntered) {
          retryWaitEntered = true
          markRetryWait()
          await new Promise<void>((resolve) => {
            releaseRetryWait = resolve
          })
          return holdMs <= 6 * 60_000
        }
        return holdMs > 0
      },
      readComposerDraft: async () => {
        const next = drafts.shift() ?? null
        if (drafts.length === 3) {
          nowMs += 4 * 60_000
        } else if (drafts.length === 0) {
          nowMs += 10 * 60_000
        }
        return next
      }
    })
    sync.tabRenamed('tab-1', 'retried')
    await enteredRetryWait
    expect(sent).toEqual([])
    releaseRetryWait()
    await flushMicrotasks()
    expect(sent).toEqual(['/rename retried'])

    sync.tabRenamed('tab-1', 'expired')
    await flushMicrotasks()
    await flushMicrotasks()
    expect(sent).toEqual(['/rename retried'])
  })

  it('never submits when the user typed into the pasted command', async () => {
    const drafts: (string | null)[] = ['', '/rename mine and my draft']
    const { sync, sent } = harness({ readComposerDraft: async () => drafts.shift() ?? null })
    sync.tabRenamed('tab-1', 'mine')
    await flushMicrotasks()
    expect(sent).toEqual([])
  })

  it('defers when the composer screen is unavailable before paste and refuses Enter if unavailable or cleared after paste', async () => {
    const prePasteDrafts: (string | null)[] = [null, '', '/rename verified']
    const { sync: retrySync, sent: retrySent } = harness({
      readComposerDraft: async () => prePasteDrafts.shift() ?? null
    })
    retrySync.tabRenamed('tab-1', 'verified')
    await flushMicrotasks()
    await flushMicrotasks()
    expect(retrySent).toEqual(['/rename verified'])

    const unavailableAfterPaste: (string | null)[] = ['', null]
    const { sync: unavailSync, sent: unavailSent } = harness({
      readComposerDraft: async () => unavailableAfterPaste.shift() ?? null
    })
    unavailSync.tabRenamed('tab-1', 'blocked')
    await flushMicrotasks()
    expect(unavailSent).toEqual([])

    const clearedAfterPaste: (string | null)[] = ['', '']
    const { sync: clearedSync, sent: clearedSent } = harness({
      readComposerDraft: async () => clearedAfterPaste.shift() ?? null
    })
    clearedSync.tabRenamed('tab-1', 'cleared')
    await flushMicrotasks()
    expect(clearedSent).toEqual([])

    expect(() => verifyClaudeRenameDraft('Try "fix login"', 'x', false)).toThrow(
      'claude_composer_busy'
    )
    expect(() => verifyClaudeRenameDraft(null, 'x', false)).toThrow('claude_composer_unavailable')
    expect(() => verifyClaudeRenameDraft(null, 'x', true)).toThrow('claude_composer_changed')
    expect(() => verifyClaudeRenameDraft('', 'x', true)).toThrow('claude_composer_changed')
  })

  it('accepts Claude pasted-text chips for long single-line /rename commands and rejects extra or multi-line text', async () => {
    const longName = 'a'.repeat(900)
    const drafts: (string | null)[] = ['', '[Pasted text #1]']
    const { sync, sent } = harness({
      readComposerDraft: async () => drafts.shift() ?? null
    })
    sync.tabRenamed('tab-1', longName)
    await flushMicrotasks()
    expect(sent).toEqual([`/rename ${longName}`])

    expect(() => verifyClaudeRenameDraft('[Pasted text #2]', longName, true)).not.toThrow()
    expect(() => verifyClaudeRenameDraft('[Pasted text #1] extra', longName, true)).toThrow(
      'claude_composer_changed'
    )
    expect(() => verifyClaudeRenameDraft('[Pasted text #1 +2 lines]', longName, true)).toThrow(
      'claude_composer_changed'
    )
    expect(() => verifyClaudeRenameDraft('[Pasted text #1]', longName, false)).toThrow(
      'claude_composer_busy'
    )
  })

  it('records open DEC 2026 synchronized-output state on HeadlessEmulator snapshots without reasserting it', async () => {
    const emulator = new HeadlessEmulator({ cols: 80, rows: 24, scrollback: 0 })
    try {
      await emulator.write('\x1b[?2026h')
      const openSnap = emulator.getSnapshot()
      expect(openSnap.modes.synchronizedOutput).toBe(true)
      expect(openSnap.rehydrateSequences).not.toContain('2026h')

      await emulator.write('\x1b[?2026l')
      expect(emulator.getSnapshot().modes.synchronizedOutput).toBe(false)
    } finally {
      emulator.dispose()
    }
  })

  it('requires proven-closed DEC 2026 state on provider-snapshot composer fallback reads', async () => {
    const rule = '─'.repeat(80)
    const capture = async (screen: string): Promise<string> => {
      const emulator = new HeadlessEmulator({ cols: 80, rows: 10, scrollback: 0 })
      try {
        await emulator.write(screen)
        return emulator.getSnapshot({ scrollbackRows: 0 }).snapshotAnsi
      } finally {
        emulator.dispose()
      }
    }
    const emptyOpenFrame = await capture(
      `\x1b[?2026h\x1b[2J\x1b[H${rule}\r\n❯ \r\n${rule}\x1b[2;3H`
    )
    const draftScreen = await capture(`\x1b[2J\x1b[H${rule}\r\n❯ wip draft\r\n${rule}\x1b[2;12H`)
    const snapshot = (data: string, synchronizedOutput?: boolean): PtyProviderBufferSnapshot => ({
      data,
      cols: 80,
      rows: 10,
      seq: 7,
      source: 'headless',
      ...(synchronizedOutput !== undefined ? { synchronizedOutput } : {})
    })

    // Open frame and omitted (older-daemon) frame state must fail closed even on an empty screen.
    expect(
      await readComposerTypedTextFromProviderSnapshot({
        getLifecycleGeneration: () => 1,
        getOutputSequence: () => 7,
        serializeBuffer: async () => snapshot(emptyOpenFrame, true)
      })
    ).toBeNull()
    expect(
      await readComposerTypedTextFromProviderSnapshot({
        getLifecycleGeneration: () => 1,
        getOutputSequence: () => 7,
        serializeBuffer: async () => snapshot(emptyOpenFrame)
      })
    ).toBeNull()

    // Proven-closed snapshots decode both empty and non-empty composers at the matching seq.
    expect(
      await readComposerTypedTextFromProviderSnapshot({
        getLifecycleGeneration: () => 1,
        getOutputSequence: () => 7,
        serializeBuffer: async () => snapshot(emptyOpenFrame, false)
      })
    ).toBe('')
    expect(
      await readComposerTypedTextFromProviderSnapshot({
        getLifecycleGeneration: () => 1,
        getOutputSequence: () => 7,
        serializeBuffer: async () => snapshot(draftScreen, false)
      })
    ).toBe('wip draft')

    // Advancing output seq or lifecycle generation invalidates the fallback read.
    expect(
      await readComposerTypedTextFromProviderSnapshot({
        getLifecycleGeneration: () => 1,
        getOutputSequence: () => 8,
        serializeBuffer: async () => snapshot(emptyOpenFrame, false)
      })
    ).toBeNull()
    let generation = 1
    expect(
      await readComposerTypedTextFromProviderSnapshot({
        getLifecycleGeneration: () => generation,
        getOutputSequence: () => 7,
        serializeBuffer: async () => {
          generation = 2
          return snapshot(emptyOpenFrame, false)
        }
      })
    ).toBeNull()
  })

  it('aborts queued and in-flight renames and clears cached agreement on resetAll (setting toggle)', async () => {
    let enabled = true
    let releaseWait: (() => void) | undefined
    const { sync, sent } = harness({
      isEnabled: () => enabled,
      waitForEmptyComposer: (_handle, signal) =>
        new Promise((resolve) => {
          releaseWait = () => resolve(!signal.aborted)
        })
    })
    sync.tabRenamed('tab-1', 'stale across toggle')
    await flushMicrotasks()
    enabled = false
    sync.resetAll()
    enabled = true
    releaseWait?.()
    await flushMicrotasks()
    expect(sent).toEqual([])

    // After resetAll, an already-agreed name can be synced again.
    let immediate = true
    const { sync: sync2, sent: sent2 } = harness({
      waitForEmptyComposer: async () => immediate
    })
    sync2.tabRenamed('tab-1', 'same name')
    await flushMicrotasks()
    expect(sent2).toEqual(['/rename same name'])
    sync2.resetAll()
    sync2.tabRenamed('tab-1', 'same name')
    await flushMicrotasks()
    expect(sent2).toEqual(['/rename same name', '/rename same name'])
    immediate = false
  })

  it('rechecks a title shown before its transcript path was known', async () => {
    let path: string | null = null
    const { sync, renamed } = harness({
      readTranscriptPath: () => path,
      readCustomTitle: async () => 'early'
    })
    sync.observeTitle(PANE, '✳ early')
    await flushMicrotasks()
    path = '/t.jsonl'
    sync.observeTurnChange(PANE)
    await flushMicrotasks()
    expect(renamed).toEqual(['early'])
  })

  it('withdraws a pending rename and forgets prior agreement when the tab title is cleared', async () => {
    let holdComposer = true
    let release: (() => void) | undefined
    const { sync, sent } = harness({
      waitForEmptyComposer: (_handle, signal) =>
        holdComposer
          ? new Promise((resolve) => {
              release = () => resolve(!signal.aborted)
            })
          : Promise.resolve(true)
    })
    sync.tabRenamed('tab-1', 'never mind')
    sync.tabRenamed('tab-1', null)
    release?.()
    await flushMicrotasks()
    expect(sent).toEqual([])

    holdComposer = false
    sync.tabRenamed('tab-1', 'kept')
    await flushMicrotasks()
    sync.tabRenamed('tab-1', null)
    sync.tabRenamed('tab-1', 'kept')
    await flushMicrotasks()
    expect(sent).toEqual(['/rename kept', '/rename kept'])
  })

  it('re-applies the tab name after switching transcripts or resetting the pane', async () => {
    let transcriptPath = '/s1.jsonl'
    const { sync, sent } = harness({ readTranscriptPath: () => transcriptPath })
    sync.tabRenamed('tab-1', 'same name')
    await flushMicrotasks()

    transcriptPath = '/s2.jsonl'
    sync.tabRenamed('tab-1', 'same name')
    await flushMicrotasks()

    sync.resetPane(PANE)
    sync.tabRenamed('tab-1', 'same name')
    await flushMicrotasks()
    expect(sent).toEqual(['/rename same name', '/rename same name', '/rename same name'])
  })

  it('resumes syncing in both directions after toggling the setting off and back on', async () => {
    let enabled = true
    let recorded: string | null = null
    const { sync, sent, renamed } = harness({
      isEnabled: () => enabled,
      readCustomTitle: async () => recorded
    })
    sync.tabRenamed('tab-1', 'v1')
    await flushMicrotasks()

    enabled = false
    recorded = 'v2'
    sync.observeTitle(PANE, '✳ v2')
    await flushMicrotasks()
    expect(renamed).toEqual([])

    enabled = true
    sync.observeTitle(PANE, '⠂ v2')
    await flushMicrotasks()
    expect(renamed).toEqual(['v2'])

    enabled = false
    sync.tabRenamed('tab-1', 'manual while off')
    enabled = true
    sync.tabRenamed('tab-1', 'v2')
    await flushMicrotasks()
    expect(sent).toEqual(['/rename v1', '/rename v2'])
  })
})

describe('Claude transcript names', () => {
  it('keeps control characters out of a session name', () => {
    expect(normalizeClaudeSessionName('fix\u0003 login\u001b[2J')).toBe('fix login [2J')
  })

  it('reads the newest custom title and skips a torn last line', () => {
    const tail = [
      '{"type":"custom-title","customTitle":"old","sessionId":"s"}',
      '{"type":"user","message":"custom-title in prose"}',
      '{"type":"custom-title","customTitle":"new","sessionId":"s"}',
      '{"type":"custom-title","customTi'
    ].join('\n')
    expect(latestClaudeCustomTitle(tail)).toBe('new')
  })

  it('matches a title with or without the status glyph', () => {
    expect(claudeTitleShowsName('my name', 'my name')).toBe(true)
    expect(claudeTitleShowsName('✳ my name', 'my name')).toBe(true)
    expect(claudeTitleShowsName('◐ my name', 'my name')).toBe(true)
    expect(claudeTitleShowsName('not my name', 'my name')).toBe(false)
    expect(claudeTitleShowsName('# urgent', 'urgent')).toBe(false)
    expect(claudeTitleShowsName('# urgent', '# urgent')).toBe(true)
  })
})
