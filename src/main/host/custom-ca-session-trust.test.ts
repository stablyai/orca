import { beforeEach, describe, expect, it, vi } from 'vitest'

type VerifyProc = (
  request: {
    hostname: string
    certificate: { data: string }
    verificationResult: number
  },
  callback: (result: number) => void
) => void

const state = vi.hoisted(() => ({
  verifyProc: null as VerifyProc | null,
  setCertificateVerifyProc: vi.fn((proc: VerifyProc | null) => {
    state.verifyProc = proc
  })
}))

vi.mock('electron', () => ({
  session: {
    defaultSession: {
      setCertificateVerifyProc: state.setCertificateVerifyProc
    }
  }
}))

import { acquireCustomCaTrust } from './custom-ca-session-trust'
import { createCaSignedCertForHost } from '../network/node-env-proxy-fetch.test-fixture'

const HOST = 'jira.example.internal'
const URL = `https://${HOST}/rest/api/2/myself`
const { caCert, leafCert } = createCaSignedCertForHost(HOST)

function verify(request: {
  hostname?: string
  data?: string
  verificationResult?: number
}): number | null {
  const proc = state.verifyProc
  if (!proc) {
    return null
  }
  let result = Number.NaN
  proc(
    {
      hostname: request.hostname ?? HOST,
      certificate: { data: request.data ?? leafCert },
      verificationResult: request.verificationResult ?? -202
    },
    (value) => {
      result = value
    }
  )
  return result
}

describe('custom CA session trust', () => {
  beforeEach(() => {
    state.setCertificateVerifyProc.mockClear()
  })

  it('overrides only Chromium authority errors for the requested host and released CA', () => {
    expect(verify({})).toBeNull()

    const release = acquireCustomCaTrust(URL, caCert)
    expect(release).not.toBeNull()
    expect(state.setCertificateVerifyProc).toHaveBeenCalledTimes(1)

    expect(verify({})).toBe(0)
    expect(verify({ verificationResult: -200 })).toBe(-3)
    expect(verify({ hostname: 'other.example.internal' })).toBe(-3)

    const wrongCa = createCaSignedCertForHost(HOST)
    expect(verify({ data: wrongCa.leafCert })).toBe(-3)

    release?.()
    expect(verify({})).toBe(-3)
  })

  it('ignores invalid CA input and keeps trust active until every overlapping request releases', () => {
    const procBefore = state.verifyProc
    expect(acquireCustomCaTrust(URL, 'not a certificate')).toBeNull()
    expect(state.verifyProc).toBe(procBefore)

    const first = acquireCustomCaTrust(URL, caCert)
    const second = acquireCustomCaTrust(URL, caCert)
    expect(verify({})).toBe(0)
    first?.()
    expect(verify({})).toBe(0)
    second?.()
    expect(verify({})).toBe(-3)
  })
})
