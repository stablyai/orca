import type { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearElectronProxyCredentialsForSession,
  setElectronProxyCredentialsForSession
} from '../network/electron-proxy-credentials'

const mocks = vi.hoisted(() => {
  const state: { request: EventEmitter | null } = { request: null }
  const proxySession = { resolveProxy: async () => '', setProxy: async () => {} }
  return { state, proxySession }
})

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return {
    net: {
      request: () => {
        const request = new Emitter()
        mocks.state.request = request
        return request
      }
    },
    session: { defaultSession: mocks.proxySession }
  }
})

const { openElectronSpeechDownloadRequest } = await import('./electron-speech-services')

const PROXY_CHALLENGE = { isProxy: true, host: 'proxy.corp.example', port: 3128 }

function answerChallenge(authInfo: { isProxy: boolean; host: string; port: number }): unknown[] {
  let answer: unknown[] | null = null
  mocks.state.request?.emit('login', authInfo, (...args: unknown[]) => {
    answer = args
  })
  if (!answer) {
    throw new Error('the proxy auth challenge went unanswered')
  }
  return answer
}

beforeEach(() => {
  setElectronProxyCredentialsForSession(mocks.proxySession, {
    host: 'proxy.corp.example',
    port: 3128,
    username: 'ada',
    password: 's3cret'
  })
  const request = openElectronSpeechDownloadRequest('https://huggingface.co/model.gguf')
  request.listen({ error: () => {}, response: () => {}, redirect: () => {} })
})

afterEach(() => {
  clearElectronProxyCredentialsForSession(mocks.proxySession)
  mocks.state.request = null
})

describe('openElectronSpeechDownloadRequest', () => {
  it('answers a proxy auth challenge once, then cancels a repeat instead of looping', () => {
    expect([answerChallenge(PROXY_CHALLENGE), answerChallenge(PROXY_CHALLENGE)]).toEqual([
      ['ada', 's3cret'],
      []
    ])
  })

  it('cancels a challenge from a proxy without matching credentials', () => {
    expect(answerChallenge({ isProxy: true, host: 'other.corp.example', port: 8080 })).toEqual([])
  })
})
