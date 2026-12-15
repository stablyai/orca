// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import { cancelBotHostSignIn, startBotHostSignIn } from './bot-host-topo-account'
import {
  isTerminalSignInWaitError,
  openBotHostApprovalPage,
  resolveWaitingSignInPrompt,
  signInWaitRetryDelayMs,
  validateBotHostApprovalUrl
} from './bot-host-topo-account-browser'

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState({ topoProfileAuthStatus: null })
})

describe('validateBotHostApprovalUrl', () => {
  it('accepts production Topo Cloud approval pages by default and when configured', () => {
    expect(validateBotHostApprovalUrl('https://cloud.topolabs.app/device?code=ABCD-1234')).toEqual({
      ok: true
    })
    expect(validateBotHostApprovalUrl('https://cloud.topolabs.app/approve')).toEqual({ ok: true })

    useAppStore.setState({
      topoProfileAuthStatus: {
        activeProfileId: 'local-default',
        configured: true,
        signInOrigin: 'https://cloud.topolabs.app',
        state: 'local',
        persistence: 'none'
      }
    })
    expect(validateBotHostApprovalUrl('https://cloud.topolabs.app/device?code=ABCD-1234')).toEqual({
      ok: true
    })
  })

  it('accepts a configured staging Topo Cloud sign-in origin and rejects mismatched origins', async () => {
    const openUrl = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('api', { shell: { openUrl } })
    useAppStore.setState({
      topoProfileAuthStatus: {
        activeProfileId: 'local-default',
        configured: true,
        signInOrigin: 'https://auth-staging.topolabs.app',
        state: 'local',
        persistence: 'none'
      }
    })
    const stagingUrl = 'https://auth-staging.topolabs.app/v1/server-sign-in/verify?request=req-1'
    expect(validateBotHostApprovalUrl(stagingUrl)).toEqual({ ok: true })
    expect(validateBotHostApprovalUrl('https://cloud.topolabs.app/device?code=ABCD-1234').ok).toBe(
      false
    )
    expect(
      validateBotHostApprovalUrl('http://auth-staging.topolabs.app/v1/server-sign-in').ok
    ).toBe(false)
    expect(
      validateBotHostApprovalUrl('https://user@auth-staging.topolabs.app/v1/server-sign-in').ok
    ).toBe(false)

    const action = await resolveWaitingSignInPrompt(
      'runtime:headless-linux',
      {
        flowId: 'flow-staging',
        provider: 'sign-in',
        revision: 2,
        phase: 'waiting',
        prompt: {
          kind: 'approve-in-browser',
          verificationUrl: stagingUrl,
          userCode: 'KQMW-XFZG',
          machineLabel: 'linux-rig-box',
          expiresAt: 1_700_000_000_000
        }
      },
      false,
      null
    )
    expect(action.kind).toBe('show')
    expect(openUrl).toHaveBeenCalledWith(stagingUrl)
  })

  it('refuses non-Topo or spoofed URLs under both default and configured origins', () => {
    for (const configuredOrigin of [undefined, 'https://auth-staging.topolabs.app']) {
      for (const hostileUrl of [
        'http://cloud.topolabs.app/device?code=ABCD-1234',
        'https://cloud.topolabs.app@evil.example/device',
        'https://cloud.topolabs.app.evil.example/device',
        'https://auth-staging.topolabs.app.evil.example/device',
        'https://evil.example/https://cloud.topolabs.app/device',
        'javascript:alert(1)',
        'file:///C:/Windows/System32/calc.exe',
        ''
      ]) {
        const result = validateBotHostApprovalUrl(hostileUrl, configuredOrigin)
        expect(result.ok, `expected ${hostileUrl} to be rejected`).toBe(false)
        if (!result.ok) {
          expect(result.error).toBeTruthy()
        }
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

describe('remote host Topo Cloud approval browser routing', () => {
  it('opens Topo Cloud approval links in the desktop browser for SSH and headless hosts and blocks hostile origins', async () => {
    const openUrl = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('api', { shell: { openUrl } })
    const approvalUrl = 'https://cloud.topolabs.app/device?code=ABCD-1234'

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
    const approvalUrl = 'https://cloud.topolabs.app/device?code=ABCD-1234'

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

  it('loads the configured staging origin when topoProfileAuthStatus is still null at startup', async () => {
    const openUrl = vi.fn().mockResolvedValue(undefined)
    const authStatus = vi.fn().mockResolvedValue({
      activeProfileId: 'local-default',
      configured: true,
      signInOrigin: 'https://auth-staging.topolabs.app',
      state: 'local',
      persistence: 'none'
    })
    vi.stubGlobal('api', { shell: { openUrl }, topoProfiles: { authStatus } })
    useAppStore.setState({ topoProfileAuthStatus: null })

    const stagingUrl = 'https://auth-staging.topolabs.app/v1/server-sign-in/verify?request=req-boot'
    const action = await resolveWaitingSignInPrompt(
      'runtime:headless-linux',
      {
        flowId: 'flow-boot',
        provider: 'sign-in',
        revision: 2,
        phase: 'waiting',
        prompt: {
          kind: 'approve-in-browser',
          verificationUrl: stagingUrl,
          userCode: 'BOOT-1234',
          machineLabel: 'linux-rig-box',
          expiresAt: 1_700_000_000_000
        }
      },
      false,
      null
    )
    expect(authStatus).toHaveBeenCalledTimes(1)
    expect(action.kind).toBe('show')
    expect(openUrl).toHaveBeenCalledWith(stagingUrl)
    expect(useAppStore.getState().topoProfileAuthStatus?.signInOrigin).toBe(
      'https://auth-staging.topolabs.app'
    )

    openUrl.mockClear()
    const hostile = await openBotHostApprovalPage('https://evil.example/device')
    expect(hostile.ok).toBe(false)
    expect(openUrl).not.toHaveBeenCalled()
  })

  it('ignores a stale browser-open rejection when a newer start reused the same flowId', async () => {
    const hostId = 'runtime:shared-flow-host' as const
    const approvalUrl = 'https://cloud.topolabs.app/device?code=ABCD-1234'
    const waitingFlow = {
      flowId: 'shared-flow-1',
      provider: 'sign-in' as const,
      revision: 2,
      phase: 'waiting' as const,
      prompt: {
        kind: 'approve-in-browser' as const,
        verificationUrl: approvalUrl,
        userCode: 'ABCD-1234',
        machineLabel: 'ubuntu-vm',
        expiresAt: 1_700_000_000_000
      }
    }
    const firstLaunch = Promise.withResolvers<void>()
    const waitCall = Promise.withResolvers<void>()
    let openCount = 0
    const openUrl = vi.fn().mockImplementation(() => {
      openCount += 1
      return openCount === 1 ? firstLaunch.promise : Promise.resolve(undefined)
    })
    const cancelledFlows: string[] = []
    const call = vi
      .fn()
      .mockImplementation(async (req: { method: string; params?: { flowId?: string } }) => {
        if (req.method === 'status.get') {
          return createCompatibleRuntimeStatusResponse('shared-flow-host')
        }
        if (req.method === 'topoAccount.signIn.start') {
          return { id: '1', ok: true, result: waitingFlow }
        }
        if (req.method === 'topoAccount.signIn.wait') {
          await waitCall.promise
          return { id: '2', ok: true, result: { ...waitingFlow, revision: 3, phase: 'cancelled' } }
        }
        if (req.method === 'topoAccount.signIn.cancel') {
          if (req.params?.flowId) {
            cancelledFlows.push(req.params.flowId)
          }
          return { id: '3', ok: true, result: {} }
        }
        return { id: '4', ok: true, result: {} }
      })
    vi.stubGlobal('api', {
      shell: { openUrl },
      runtimeEnvironments: {
        call,
        getStatus: vi
          .fn()
          .mockResolvedValue(createCompatibleRuntimeStatusResponse('shared-flow-host'))
      }
    })
    useAppStore.setState({
      topoProfileAuthStatus: {
        activeProfileId: 'local-default',
        configured: true,
        signInOrigin: 'https://cloud.topolabs.app',
        state: 'local',
        persistence: 'none'
      }
    })

    const startA = startBotHostSignIn(hostId)
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1))

    const startB = startBotHostSignIn(hostId)
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(call).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'topoAccount.signIn.wait' })
      )
    )

    firstLaunch.reject(new Error('Stale launch failed'))
    await startA

    expect(cancelledFlows).toEqual([])

    cancelBotHostSignIn(hostId)
    waitCall.resolve()
    await startB
  })
})
