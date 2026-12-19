import { describe, expect, it, vi } from 'vitest'
import { GOOGLE_HOST_COPY } from '../../shared/host-copy/google-host-copy'
import { HostCopyError } from '../../shared/host-copy/host-copy-error'
import { serveLoopbackCallback } from '../orca-profiles/cloud-auth/loopback-callback'

const { run } = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('./google-sign-in-run', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runGoogleSignIn: run
}))
vi.mock('./google-credential-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveGoogleDefaultAccount: async () => null
}))

import { GoogleConnect } from './google-connect'

describe('Google sign-in host copy', () => {
  it('keeps the run errors English byte-identical', () => {
    expect(GOOGLE_HOST_COPY.googleSignInExpired).toBe(
      'The Google sign-in expired. Start again in Quibo.'
    )
    expect(GOOGLE_HOST_COPY.googleSignInCancelled).toBe('The Google sign-in was cancelled.')
    expect(GOOGLE_HOST_COPY.googleSignInPortUnavailable).toBe(
      "Quibo couldn't open a local port for Google to return to."
    )
    expect(GOOGLE_HOST_COPY.googleSignInFailed).toBe(
      'The Google sign-in failed. Start again in Quibo.'
    )
    expect(GOOGLE_HOST_COPY.googleSignInNotStarted).toBe('The Google sign-in did not start.')
    expect(GOOGLE_HOST_COPY.googleSignInSaveFailed).toBe(
      'Quibo couldn’t save the Google account on this computer. Try again.'
    )
  })

  it('rejects a loopback wait with the error a maker returns, and a sentence as a plain Error', async () => {
    const serve = (cancelled: string | (() => Error)) =>
      serveLoopbackCallback<string>({
        path: '/callback',
        timeoutMs: 1_000,
        signal: AbortSignal.abort(),
        errors: { timeout: 't', cancelled, unavailable: 'u', failed: 'f' },
        read: () => ({ kind: 'accept', value: 'v' }),
        onListening: () => {},
        successPage: 'ok'
      })
    const coded = await serve(() => new HostCopyError('googleSignInCancelled')).catch(
      (error: unknown) => error
    )
    expect(coded).toBeInstanceOf(HostCopyError)
    expect(coded).toMatchObject({
      message: 'The Google sign-in was cancelled.',
      data: { hostCopy: { code: 'googleSignInCancelled' } }
    })
    const plain = await serve('Cancelled.').catch((error: unknown) => error)
    expect(plain).not.toBeInstanceOf(HostCopyError)
    expect(plain).toMatchObject({ message: 'Cancelled.' })
  })

  it('sends a coded failure on the wire with its English', async () => {
    run.mockRejectedValue(new HostCopyError('googleSignInNetwork'))
    const google = new GoogleConnect({ client: () => null })
    const started = await google.startSignIn('phone-1', { services: ['gmail'], openBrowser: false })
    let status = started
    while (status.phase !== 'failed') {
      status = await google.waitSignIn('phone-1', started.flowId, status.revision)
    }
    expect(status).toMatchObject({
      error: GOOGLE_HOST_COPY.googleSignInNetwork,
      errorCode: 'googleSignInNetwork'
    })
    expect(status).not.toHaveProperty('errorParams')
  })
})
