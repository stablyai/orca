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

  it('delivers Step follow-up without a duplicate pre-paste ownership probe', async () => {
    inspectRuntimeTerminalProcessMock.mockResolvedValue({
      foregroundProcess: 'step',
      verifiedForegroundAgent: 'step',
      verifiedForegroundProcessKey: 'step-a',
      hasChildProcesses: true
    })
    pasteDraftToAgentPtyWhenReadyMock.mockResolvedValue(true)

    await expect(
      sendFollowupPromptWhenAgentReady({
        ptyId: 'pty-1',
        agent: 'step',
        prompt: 'hello verified step'
      })
    ).resolves.toBe(true)
    expect(inspectRuntimeTerminalProcessMock).toHaveBeenCalledTimes(1)
    expect(pasteDraftToAgentPtyWhenReadyMock).toHaveBeenCalledTimes(1)
    expect(pasteDraftToAgentPtyWhenReadyMock.mock.calls[0]?.[0]).not.toHaveProperty('beforePaste')
  })

  it('keeps the post-readiness fence for unprobed follow-up agents', async () => {
    inspectRuntimeTerminalProcessMock
      .mockResolvedValueOnce({ foregroundProcess: 'claude', hasChildProcesses: true })
      // The agent exited during readiness; the fence rejects the paste.
      .mockResolvedValueOnce({ foregroundProcess: 'zsh', hasChildProcesses: true })
      .mockResolvedValue({ foregroundProcess: 'claude', hasChildProcesses: true })
    pasteDraftToAgentPtyWhenReadyMock.mockImplementation(
      async (args: { beforePaste?: () => Promise<boolean> }) =>
        (await args.beforePaste?.()) === true
    )

    await expect(
      sendFollowupPromptWhenAgentReady({
        ptyId: 'pty-1',
        agent: 'claude',
        prompt: 'hello claude'
      })
    ).resolves.toBe(false)
    await expect(
      sendFollowupPromptWhenAgentReady({
        ptyId: 'pty-1',
        agent: 'claude',
        prompt: 'hello verified claude'
      })
    ).resolves.toBe(true)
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
      verifiedForegroundProcessKey: 'step-a',
      hasChildProcesses: true
    })
    await expect(waitForAgentReady('tab-1', 'step', { timeoutMs: 1_000 })).resolves.toEqual({
      ready: true,
      reason: 'foreground-match'
    })
  })

  it('does not let an idle title bypass Step Code foreground verification', async () => {
    storeState.runtimePaneTitlesByTabId = { 'tab-1': { '1': '✳ Claude Code' } }
    inspectRuntimeTerminalProcessMock.mockResolvedValue({
      foregroundProcess: 'step',
      verifiedForegroundAgent: null,
      hasChildProcesses: true
    })

    const pending = waitForAgentReady('tab-1', 'step', { timeoutMs: 1_000 })
    await vi.advanceTimersByTimeAsync(1_500)

    await expect(pending).resolves.toEqual({ ready: false, reason: 'timeout' })
  })
})
