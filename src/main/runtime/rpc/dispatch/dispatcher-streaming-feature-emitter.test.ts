import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  rememberBrowserPasswordAgentFilledValue,
  resetBrowserPasswordAgentFilledValuesForTests
} from '../../../browser-passwords/browser-password-agent-filled-values'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcResponse } from '../core'
import { createDispatcherStreamingFeatureEmitter } from './dispatcher-streaming-feature-emitter'

// Made up for these tests only.
const FILLED = 'e2e-Vt9kq-lantern-4417-zz'
const meta = { runtimeId: 'runtime-1' }

function emitterFor(method: string): { emit: (result: unknown) => void; replies: RpcResponse[] } {
  const replies: RpcResponse[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the emitter only records feature interactions on the runtime.
  const runtime = { recordFeatureInteraction: vi.fn() } as unknown as OrcaRuntimeService
  const { emit } = createDispatcherStreamingFeatureEmitter(
    runtime,
    { id: 'stream-1', authToken: 't', method },
    meta,
    (response) => replies.push(response)
  )
  return { emit, replies }
}

describe('streamed replies', () => {
  afterEach(() => resetBrowserPasswordAgentFilledValuesForTests())

  it('scrub a filled password from each browser.* event, keeping it a stream event', () => {
    rememberBrowserPasswordAgentFilledValue(3, FILLED)
    const { emit, replies } = emitterFor('browser.grab.watch')
    emit({ type: 'navigated', url: `https://site.test/done?p=${encodeURIComponent(FILLED)}` })
    expect(replies).toEqual([
      {
        id: 'stream-1',
        ok: true,
        streaming: true,
        result: { type: 'navigated', url: 'https://site.test/done?p=[redacted]' },
        _meta: meta
      }
    ])
  })

  it('leave other methods alone', () => {
    rememberBrowserPasswordAgentFilledValue(3, FILLED)
    const { emit, replies } = emitterFor('terminal.subscribe')
    emit({ data: FILLED })
    expect(replies[0]).toMatchObject({ result: { data: FILLED } })
  })
})
