import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { bindStartupDraftPaste } from './startup-draft-paste'

const effects = vi.hoisted(() => ({
  toastMessage: vi.fn<(message: string, options?: { action?: { onClick: () => void } }) => void>(),
  copyClipboardText: vi.fn(async () => undefined),
  inspectProcess: vi.fn(async () => ({ foregroundProcess: 'freehand' }))
}))

vi.mock('sonner', () => ({ toast: { message: effects.toastMessage } }))
vi.mock('@/diagnostics/telemetry/telemetry', () => ({ track: vi.fn() }))
vi.mock('@/lib/clipboard/copy-clipboard-text', () => ({
  copyClipboardText: effects.copyClipboardText
}))
vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: effects.inspectProcess
}))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      tabsByWorktree: { 'wt-1': [{ id: 'tab-1', ptyId: 'pty-1' }] },
      activeWorktreeId: 'wt-1'
    })
  }
}))

type DeadlineSession = Parameters<typeof bindStartupDraftPaste>[0]

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the startup draft installer under test reads only the session fields provided here.
  return value as T
}

function bindDraftSession(agent: TuiAgent, draft: string) {
  const writes: string[] = []
  let hibernationInputRecorded = false
  const transport = {
    getPtyId: () => 'pty-1',
    sendInput: (data: string) => {
      writes.push(data)
      return true
    }
  }
  const session = testDouble<DeadlineSession & { startupDraftPasteAttempted: boolean }>({
    pane: { id: 1 },
    disposed: false,
    transport,
    deps: {
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      paneTransportsRef: { current: new Map([[1, transport]]) }
    },
    shouldDeliverStartupViaTerminalPaste: false,
    startupDraftAgentConfig: TUI_AGENT_CONFIG[agent],
    startupDraftAgent: agent,
    startupDraftPrompt: draft,
    ownsStartupDraftPaste: true,
    unservedSshTargetId: undefined,
    startupDraftPasteAttempted: false,
    recordTerminalInputForHibernation: () => {
      hibernationInputRecorded = true
    }
  })
  bindStartupDraftPaste(session)
  return {
    session,
    writes,
    hibernationInputRecorded: () => hibernationInputRecorded
  }
}

function lastToastOptions(): { action?: { onClick: () => void } } | undefined {
  return effects.toastMessage.mock.calls.at(-1)?.[1]
}

beforeEach(() => {
  vi.useFakeTimers()
  effects.toastMessage.mockClear()
  effects.copyClipboardText.mockClear()
  effects.inspectProcess.mockClear()
  effects.inspectProcess.mockResolvedValue({ foregroundProcess: 'freehand' })
})

afterEach(() => {
  vi.useRealTimers()
})

it('abandons a timed-out Freehand startup draft into the Copy toast instead of pasting or stalling', async () => {
  const draft = 'notes line one\nsecond line with "quotes"'
  const { session, writes } = bindDraftSession('freehand', draft)
  vi.advanceTimersByTime(20_000)

  expect(writes).toEqual([])
  expect(session.startupDraftPasteAttempted).toBe(true)
  expect(effects.inspectProcess).not.toHaveBeenCalled()
  expect(effects.toastMessage).toHaveBeenCalledTimes(1)
  lastToastOptions()?.action?.onClick()
  await Promise.resolve()
  expect(effects.copyClipboardText).toHaveBeenCalledWith(expect.objectContaining({ text: draft }))

  session.observeStartupDraftPasteReadiness('\x1b[?1049h\r\n\x1b[1m› \x1b[0mAsk anything\r\n')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(writes).toEqual([])
  expect(effects.toastMessage).toHaveBeenCalledTimes(1)
})

it('still abandons with a recoverable Copy notice when python3.12 owns the foreground at deadline', () => {
  const draft = 'keep these notes safe'
  effects.inspectProcess.mockResolvedValue({ foregroundProcess: 'python3.12' })
  const { session, writes } = bindDraftSession('freehand', draft)
  vi.advanceTimersByTime(20_000)

  expect(writes).toEqual([])
  expect(session.startupDraftPasteAttempted).toBe(true)
  expect(effects.inspectProcess).not.toHaveBeenCalled()
  expect(effects.toastMessage).toHaveBeenCalledTimes(1)
  expect(lastToastOptions()?.action).toBeDefined()
})

it('pastes a Freehand startup draft once on the composer marker before the deadline and never after', async () => {
  const draft = 'launch task with "quotes"\n-dash line'
  const { session, writes, hibernationInputRecorded } = bindDraftSession('freehand', draft)

  session.observeStartupDraftPasteReadiness(
    '\x1b[?2004h\r\n Do you trust the files in this folder?\r\n'
  )
  await vi.advanceTimersByTimeAsync(5_000)
  expect(writes).toEqual([])

  session.observeStartupDraftPasteReadiness('\x1b[?1049h\r\n\x1b[1m› \x1b[0mAsk anything\r\n')
  for (let i = 0; i < 10 && !hibernationInputRecorded(); i++) {
    await vi.advanceTimersByTimeAsync(1)
  }
  const expectedPaste = `${BRACKETED_PASTE_START}${draft.replaceAll('\n', '\r')}${BRACKETED_PASTE_END}`
  expect(writes.join('')).toBe(expectedPaste)
  expect(session.startupDraftPasteAttempted).toBe(true)
  expect(hibernationInputRecorded()).toBe(true)

  await vi.advanceTimersByTimeAsync(30_000)
  const writeCountAfterPaste = writes.length
  session.observeStartupDraftPasteReadiness('\x1b[?1049h\r\n\x1b[1m› \x1b[0mAsk anything\r\n')
  await vi.advanceTimersByTimeAsync(30_000)
  expect(writes.length).toBe(writeCountAfterPaste)
  expect(writes.join('')).toBe(expectedPaste)
  expect(effects.toastMessage).not.toHaveBeenCalled()
})
