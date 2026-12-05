// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalForegroundObservation } from '../../../../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import { evaluateLaunchDraftBeforePaste } from './agent-launch-draft-hook'
import { pasteDraftToAgentPtyWhenReady } from './agent-paste-draft'

const mocks = vi.hoisted(() => ({
  inspectRuntimeTerminalProcess: vi.fn(),
  evaluateDraftHook: vi.fn(),
  sendRuntimePtyInputVerified: vi.fn(),
  waitForAgentDraftInputReady: vi.fn()
}))

vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: (...args: unknown[]) =>
    mocks.inspectRuntimeTerminalProcess(...args)
}))

vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-verified-input', () => ({
  sendRuntimePtyInputVerified: (...args: unknown[]) => mocks.sendRuntimePtyInputVerified(...args)
}))

vi.mock('./agent-draft-readiness', () => ({
  waitForAgentDraftInputReady: (...args: unknown[]) => mocks.waitForAgentDraftInputReady(...args)
}))

function observedForeground(
  ptyId: string,
  foregroundKind: 'shell' | 'non-shell',
  processName: string
): { foregroundObservation: TerminalForegroundObservation } {
  return {
    foregroundObservation: {
      ptyId,
      ptyIncarnationId: 'inc-1',
      authorityGeneration: 'gen-1',
      observationEpoch: 1,
      capturedAgeMs: 4,
      verdict: 'observed',
      source: 'pty-master',
      foregroundKind,
      processName
    }
  }
}

beforeEach(() => {
  mocks.inspectRuntimeTerminalProcess.mockReset()
  mocks.evaluateDraftHook.mockReset()
  mocks.sendRuntimePtyInputVerified.mockReset()
  mocks.waitForAgentDraftInputReady.mockReset()
  mocks.sendRuntimePtyInputVerified.mockResolvedValue(true)
  mocks.waitForAgentDraftInputReady.mockResolvedValue(true)
  mocks.evaluateDraftHook.mockResolvedValue({
    allowed: true,
    text: 'echo run-me',
    enter: true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stubs only the pty hook surface read by evaluateLaunchDraftBeforePaste.
  window.api = {
    pty: {
      evaluateDraftHook: (...args: unknown[]) => mocks.evaluateDraftHook(...args)
    }
  } as unknown as typeof window.api
})

afterEach(() => {
  vi.useRealTimers()
})

describe('evaluateLaunchDraftBeforePaste hook-added Enter guard', () => {
  it('refuses draft and Enter when foreground proves an exited shell', async () => {
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue(
      observedForeground('pty-local-1', 'shell', 'zsh')
    )

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'pty-local-1',
      content: 'echo run-me',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toEqual({ allowed: false })
  })

  it('withholds hook-added Enter when foreground inspection times out past 1s', async () => {
    vi.useFakeTimers()
    mocks.inspectRuntimeTerminalProcess.mockReturnValue(new Promise(() => {}))

    const pending = evaluateLaunchDraftBeforePaste({
      ptyId: 'pty-local-1',
      content: 'echo run-me',
      inputKind: 'launch',
      submit: false
    })

    await vi.advanceTimersByTimeAsync(1100)
    await expect(pending).resolves.toEqual({
      allowed: true,
      text: 'echo run-me',
      submit: false
    })
  })

  it('withholds hook-added Enter on remote runtime PTYs where foregroundOnly cannot prove foreground', async () => {
    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'remote:env-1:term-1',
      content: 'echo run-me',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toEqual({ allowed: true, text: 'echo run-me', submit: false })
    expect(mocks.inspectRuntimeTerminalProcess).not.toHaveBeenCalled()
  })

  it('withholds hook-added Enter when foreground inspection throws an error', async () => {
    mocks.inspectRuntimeTerminalProcess.mockRejectedValue(new Error('ipc_disconnected'))

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'pty-local-1',
      content: 'echo run-me',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toEqual({ allowed: true, text: 'echo run-me', submit: false })
  })

  it('withholds hook-added Enter when foreground observation is unverifiable (Windows/SSH/old_host)', async () => {
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue({
      foregroundProcess: null,
      hasChildProcesses: false,
      verdict: 'unverifiable',
      reason: 'old_host'
    })

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'ssh:conn-1:pty-1',
      content: 'echo run-me',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toEqual({ allowed: true, text: 'echo run-me', submit: false })
  })

  it('refuses Enter-only hook rewrite on unproven foreground so nothing is written', async () => {
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: '',
      enter: true
    })

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'remote:env-1:term-1',
      content: 'draft',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toEqual({ allowed: false })
  })

  it('allows hook-added Enter when fresh foreground observation confirms a non-shell process', async () => {
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue(
      observedForeground('pty-local-1', 'non-shell', 'claude')
    )

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'pty-local-1',
      content: 'fix the bug',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toMatchObject({ allowed: true, text: 'echo run-me', submit: true })
    if (result.allowed) {
      expect(typeof result.confirmSubmit).toBe('function')
    }
  })

  it('withholds Enter and reports pasted=true if the agent exits during the post-paste delay', async () => {
    vi.useFakeTimers()
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce(observedForeground('pty-local-1', 'non-shell', 'claude'))
      .mockResolvedValueOnce(observedForeground('pty-local-1', 'shell', 'zsh'))

    const pending = pasteDraftToAgentPtyWhenReady({
      ptyId: 'pty-local-1',
      content: 'echo run-me',
      agent: 'claude',
      submit: false,
      forcePaste: true
    })

    await vi.runAllTimersAsync()
    await expect(pending).resolves.toBe(true)
    const written = mocks.sendRuntimePtyInputVerified.mock.calls.map((call) => call[1])
    expect(written).toEqual(['\x1b[200~echo run-me\x1b[201~'])
  })

  it('keeps non-Enter drafts allowed on remote PTYs when hook does not add Enter', async () => {
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: 'draft only',
      enter: false
    })

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'remote:env-1:term-1',
      content: 'draft only',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toEqual({ allowed: true, text: 'draft only', submit: false })
    expect(mocks.inspectRuntimeTerminalProcess).not.toHaveBeenCalled()
  })
})
