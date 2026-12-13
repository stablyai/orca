// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  isTerminalSignInWaitError,
  openBotHostApprovalPage,
  resolveWaitingSignInPrompt,
  signInWaitRetryDelayMs,
  validateBotHostApprovalUrl
} from './bot-host-orca-account-browser'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('validateBotHostApprovalUrl', () => {
  it('accepts Orca Cloud approval pages and rejects non-Orca or spoofed URLs', () => {
    expect(validateBotHostApprovalUrl('https://login.onorca.dev/device?code=ABCD-1234')).toEqual({
      ok: true
    })
    expect(validateBotHostApprovalUrl('https://login.onorca.dev/approve')).toEqual({ ok: true })

    for (const hostileUrl of [
      'http://login.onorca.dev/device?code=ABCD-1234',
      'https://login.onorca.dev@evil.example/device',
      'https://login.onorca.dev.evil.example/device',
      'https://evil.example/https://login.onorca.dev/device',
      'javascript:alert(1)',
      'file:///C:/Windows/System32/calc.exe',
      ''
    ]) {
      const result = validateBotHostApprovalUrl(hostileUrl)
      expect(result.ok, `expected ${hostileUrl} to be rejected`).toBe(false)
      if (!result.ok) {
        expect(result.error).toBeTruthy()
      }
    }
  })
})

describe('sign-in wait retry bounds', () => {
  it('treats stopped, unavailable, and inactive-flow errors as terminal and caps transient backoff', () => {
    const idleStopped = new RuntimeRpcCallError({
      id: '1',
      ok: false,
      error: { code: 'runtime_idle_stopped', message: 'Host idle stopped' }
    })
    const unavailable = new RuntimeRpcCallError({
      id: '2',
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: 'Host disconnected' }
    })
    const transient = new RuntimeRpcCallError({
      id: '3',
      ok: false,
      error: { code: 'timeout', message: 'Timed out' }
    })

    expect(isTerminalSignInWaitError(idleStopped)).toBe(true)
    expect(isTerminalSignInWaitError(unavailable)).toBe(true)
    expect(
      isTerminalSignInWaitError(new Error('This sign-in is no longer active in this client.'))
    ).toBe(true)
    expect(isTerminalSignInWaitError(transient)).toBe(false)

    expect(signInWaitRetryDelayMs(1)).toBe(2_000)
    expect(signInWaitRetryDelayMs(2)).toBe(4_000)
    expect(signInWaitRetryDelayMs(3)).toBe(8_000)
    expect(signInWaitRetryDelayMs(4)).toBeNull()
  })
})

describe('remote host Orca Cloud approval browser routing', () => {
  it('opens Orca Cloud approval links in the desktop browser for SSH and headless hosts and blocks hostile origins', async () => {
    const openUrl = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('api', { shell: { openUrl } })
    const approvalUrl = 'https://login.onorca.dev/device?code=ABCD-1234'

    for (const hostId of ['runtime:ubuntu-ssh', 'runtime:headless-linux'] as const) {
      openUrl.mockClear()
      const action = await resolveWaitingSignInPrompt(
        hostId,
        {
          flowId: 'flow-1',
          provider: 'sign-in',
          revision: 1,
          phase: 'waiting',
          prompt: {
            kind: 'approve-in-browser',
            verificationUrl: approvalUrl,
            userCode: 'ABCD-1234',
            machineLabel: 'ubuntu-vm',
            expiresAt: 1_700_000_000_000
          }
        },
        false,
        null
      )
      expect(action.kind).toBe('show')
      expect(openUrl).toHaveBeenCalledWith(approvalUrl)

      openUrl.mockClear()
      const rejected = await openBotHostApprovalPage('https://evil.example/device')
      expect(rejected.ok).toBe(false)
      expect(validateBotHostApprovalUrl('https://evil.example/device').ok).toBe(false)
      expect(openUrl).not.toHaveBeenCalled()
    }
  })

  it('fails the prompt instead of marking it opened when shell.openUrl rejects', async () => {
    const openUrl = vi.fn().mockRejectedValue(new Error('No browser'))
    vi.stubGlobal('api', { shell: { openUrl } })
    const approvalUrl = 'https://login.onorca.dev/device?code=ABCD-1234'

    const openResult = await openBotHostApprovalPage(approvalUrl)
    expect(openResult.ok).toBe(false)

    const action = await resolveWaitingSignInPrompt(
      'runtime:ubuntu-ssh',
      {
        flowId: 'flow-2',
        provider: 'sign-in',
        revision: 1,
        phase: 'waiting',
        prompt: {
          kind: 'approve-in-browser',
          verificationUrl: approvalUrl,
          userCode: 'ABCD-1234',
          machineLabel: 'ubuntu-vm',
          expiresAt: 1_700_000_000_000
        }
      },
      false,
      null
    )
    expect(action).toEqual({
      kind: 'fail',
      error: 'Couldn’t open your browser. Try again.'
    })
  })
})
