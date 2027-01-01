import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createDraftPasteReadyScanner } from '#shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import {
  waitForWorktreeStartupDraft,
  type WorktreeStartupReadinessHost
} from './runtime-worktree-startup-readiness'

const fixture = (name: string): string =>
  readFileSync(join(__dirname, '../../__fixtures__', `${name}.txt`), 'utf8')

afterEach(() => {
  vi.useRealTimers()
})

it('holds a Freehand launch through the trust window and pastes only once the composer renders', async () => {
  vi.useFakeTimers()
  const trust = fixture('freehand-trust-dialog')
  const afterTrust = fixture('freehand-post-trust-composer-ready')
  expect(createDraftPasteReadyScanner('freehand-composer-prompt').observe(trust)).toEqual({
    ready: false,
    armQuietTimer: false
  })
  // Shells also turn on bracketed paste: without alt-screen, even a matching composer row stays unready.
  expect(
    createDraftPasteReadyScanner('freehand-composer-prompt').observe(
      '\x1b[?2004h\r\n\x1b[1m› \x1b[0mAsk anything\r\n'
    )
  ).toEqual({
    ready: false,
    armQuietTimer: false
  })
  expect(
    createDraftPasteReadyScanner('freehand-composer-prompt').observe(
      '\x1b[?1049h\r\n\x1b[1m› \x1b[0mAsk anything\r\n\x1b[?1049l\r\n$ '
    )
  ).toEqual({
    ready: false,
    armQuietTimer: false
  })
  const reentered = createDraftPasteReadyScanner('freehand-composer-prompt')
  expect(reentered.observe('\x1b[?1049h\r\n› A\r\n\x1b[?1049l\r\n$ ').ready).toBe(false)
  expect(reentered.observe('\x1b[?1049h\r\n› B\r\n')).toEqual({
    ready: true,
    armQuietTimer: false
  })

  let emit: (data: string) => void = () => {}
  const host: WorktreeStartupReadinessHost = {
    getPtyId: () => 'pty-1',
    getForegroundProcess: async () => 'python3.12',
    subscribeToData: (_ptyId, listener) => {
      emit = listener
      return () => {}
    },
    readRecentOutput: () => trust,
    write: () => {}
  }
  let outcome: string | null | undefined
  const ready = waitForWorktreeStartupDraft(host, 'terminal-1', 'freehand', {
    timeoutMs: 20_000
  }).then((value) => {
    outcome = value
  })
  await vi.advanceTimersByTimeAsync(5000)
  expect(outcome).toBeUndefined()

  emit(afterTrust.slice(afterTrust.indexOf('\x1b[?1049h')))
  await vi.advanceTimersByTimeAsync(0)
  expect(outcome).toBe('pty-1')
  await ready
})

it('never settles a Freehand prompt on trust output even past the readiness deadline', async () => {
  vi.useFakeTimers()
  let outcome: string | null | undefined = 'pending'
  const ready = waitForWorktreeStartupDraft(
    {
      getPtyId: () => 'pty-1',
      getForegroundProcess: async () => 'python3.12',
      subscribeToData: () => () => {},
      readRecentOutput: () => fixture('freehand-trust-dialog'),
      write: () => {}
    },
    'terminal-1',
    'freehand',
    { timeoutMs: 20_000 }
  ).then((value) => {
    outcome = value
  })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(outcome).toBeNull()
  await ready
})
