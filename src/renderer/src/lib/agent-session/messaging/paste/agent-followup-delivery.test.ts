import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type MockStoreState = {
  ptyIdsByTabId: Record<string, string[]>
  runtimePaneTitlesByTabId: Record<string, Record<string, string>>
  tabsByWorktree: Record<string, { id: string; title?: string }[]>
}

const { inspectRuntimeTerminalProcessMock, pasteDraftToAgentPtyWhenReadyMock, storeState } =
  vi.hoisted(() => {
    const initialStoreState: MockStoreState = {
      ptyIdsByTabId: {},
      runtimePaneTitlesByTabId: {},
      tabsByWorktree: {}
    }
    return {
      inspectRuntimeTerminalProcessMock: vi.fn(),
      pasteDraftToAgentPtyWhenReadyMock: vi.fn(),
      storeState: initialStoreState
    }
  })

vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: inspectRuntimeTerminalProcessMock
}))

vi.mock('@/lib/agent-session/messaging/paste/agent-paste-draft', () => ({
  pasteDraftToAgentPtyWhenReady: pasteDraftToAgentPtyWhenReadyMock
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => storeState
  }
}))

import { sendFollowupPromptWhenAgentReady } from './agent-followup-delivery'
import { waitForAgentReady } from './agent-ready-wait'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { setTimeout: globalThis.setTimeout })
  inspectRuntimeTerminalProcessMock.mockReset()
  pasteDraftToAgentPtyWhenReadyMock.mockReset()
  storeState.ptyIdsByTabId = { 'tab-1': ['pty-1'] }
  storeState.runtimePaneTitlesByTabId = {}
  storeState.tabsByWorktree = {}
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Step Code foreground verification in follow-up delivery and ready wait', () => {
  it('suppresses follow-up paste when foreground is Smallstep or unverified bare step', async () => {
    inspectRuntimeTerminalProcessMock.mockResolvedValue({
      foregroundProcess: 'step',
      verifiedForegroundAgent: null,
      hasChildProcesses: true
    })

    const pending = sendFollowupPromptWhenAgentReady({
      ptyId: 'pty-1',
      agent: 'step',
      prompt: 'do not paste into smallstep'
    })
    await vi.advanceTimersByTimeAsync(10_000)

    await expect(pending).resolves.toBe(false)
    expect(pasteDraftToAgentPtyWhenReadyMock).not.toHaveBeenCalled()
  })

  it('delivers follow-up paste only while Step Code foreground identity remains verified', async () => {
    inspectRuntimeTerminalProcessMock.mockResolvedValueOnce({
      foregroundProcess: 'step',
      verifiedForegroundAgent: 'step',
      hasChildProcesses: true
    })
    // Before paste fires, Step Code exited and Smallstep took the foreground.
    inspectRuntimeTerminalProcessMock.mockResolvedValueOnce({
      foregroundProcess: 'step',
      verifiedForegroundAgent: null,
      hasChildProcesses: true
    })
    pasteDraftToAgentPtyWhenReadyMock.mockImplementation(
      async (args: { beforePaste?: () => Promise<boolean> }) => {
        const stillOwned = await args.beforePaste?.()
        return stillOwned === true
      }
    )

    const switchedResult = await sendFollowupPromptWhenAgentReady({
      ptyId: 'pty-1',
      agent: 'step',
      prompt: 'hello step'
    })
    expect(switchedResult).toBe(false)
    expect(pasteDraftToAgentPtyWhenReadyMock).toHaveBeenCalledTimes(1)

    // When both readiness and pre-paste checks verify Step Code, delivery succeeds.
    inspectRuntimeTerminalProcessMock.mockResolvedValue({
      foregroundProcess: 'step',
      verifiedForegroundAgent: 'step',
      hasChildProcesses: true
    })
    const verifiedResult = await sendFollowupPromptWhenAgentReady({
      ptyId: 'pty-1',
      agent: 'step',
      prompt: 'hello verified step'
    })
    expect(verifiedResult).toBe(true)
  })

  it('does not accept Smallstep via foreground-match or child-process fallback in waitForAgentReady', async () => {
    inspectRuntimeTerminalProcessMock.mockResolvedValue({
      foregroundProcess: 'step',
      verifiedForegroundAgent: null,
      hasChildProcesses: true
    })

    const pending = waitForAgentReady('tab-1', 'step', { timeoutMs: 1_000 })
    await vi.advanceTimersByTimeAsync(1_500)

    await expect(pending).resolves.toEqual({ ready: false, reason: 'timeout' })

    inspectRuntimeTerminalProcessMock.mockResolvedValue({
      foregroundProcess: 'step',
      verifiedForegroundAgent: 'step',
      hasChildProcesses: true
    })
    await expect(waitForAgentReady('tab-1', 'step', { timeoutMs: 1_000 })).resolves.toEqual({
      ready: true,
      reason: 'foreground-match'
    })
  })
})
