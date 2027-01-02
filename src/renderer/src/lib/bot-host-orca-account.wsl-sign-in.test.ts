// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  resolveWaitingSignInPrompt,
  validateBotHostApprovalUrl
} from './bots/hosts/bot-host-orca-account-browser'

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState({ orcaProfileAuthStatus: null })
})

describe('validateBotHostApprovalUrl', () => {
  it('accepts production Orca Cloud approval pages by default and when configured', () => {
    expect(validateBotHostApprovalUrl('https://login.onorca.dev/device?code=ABCD-1234')).toEqual({
      ok: true
    })
    expect(validateBotHostApprovalUrl('https://login.onorca.dev/approve')).toEqual({ ok: true })

    useAppStore.setState({
      orcaProfileAuthStatus: {
        activeProfileId: 'local-default',
        configured: true,
        signInOrigin: 'https://login.onorca.dev',
        state: 'local',
        persistence: 'none'
      }
    })
    expect(validateBotHostApprovalUrl('https://login.onorca.dev/device?code=ABCD-1234')).toEqual({
      ok: true
    })
  })

  it('accepts a configured staging Orca Cloud sign-in origin and rejects mismatched origins', async () => {
    const openUrl = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('api', { shell: { openUrl } })
    useAppStore.setState({
      orcaProfileAuthStatus: {
        activeProfileId: 'local-default',
        configured: true,
        signInOrigin: 'https://auth-staging.onorca.dev',
        state: 'local',
        persistence: 'none'
      }
    })
    const stagingUrl = 'https://auth-staging.onorca.dev/v1/server-sign-in/verify?request=req-1'
    expect(validateBotHostApprovalUrl(stagingUrl)).toEqual({ ok: true })
    expect(validateBotHostApprovalUrl('https://login.onorca.dev/device?code=ABCD-1234').ok).toBe(
      false
    )
    expect(validateBotHostApprovalUrl('http://auth-staging.onorca.dev/v1/server-sign-in').ok).toBe(
      false
    )
    expect(
      validateBotHostApprovalUrl('https://user@auth-staging.onorca.dev/v1/server-sign-in').ok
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

  it('refuses non-Orca or spoofed URLs under both default and configured origins', () => {
    for (const configuredOrigin of [undefined, 'https://auth-staging.onorca.dev']) {
      for (const hostileUrl of [
        'http://login.onorca.dev/device?code=ABCD-1234',
        'https://login.onorca.dev@evil.example/device',
        'https://login.onorca.dev.evil.example/device',
        'https://auth-staging.onorca.dev.evil.example/device',
        'https://evil.example/https://login.onorca.dev/device',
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
