// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as CallModuleNamespace from './cloud-bots-call'

type CallModule = typeof CallModuleNamespace

const call = vi.hoisted(() => vi.fn(async () => ({ ok: true, value: { dismissed: true } })))
vi.mock('./cloud-bots-call', async (importOriginal) => ({
  ...(await importOriginal<CallModule>()),
  cloudBotsCall: call,
  newCloudBotsRequestId: () => 'req_dismiss_1'
}))

import { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import { useCloudBotNeedsYou } from './use-cloud-bot-needs-you'

const KEPT = NeedsYouItem.parse({
  kind: 'handback_saved',
  botId: 'cb_0123456789abcdef01234567',
  runId: 'cbr_0123456789abcdef01234567',
  workspaceId: 'cbw_0123456789abcdef01234567',
  title: 'Your old workspace is kept read-only until Nov 29.',
  createdAt: 1_795_000_000_000,
  saved: { sandboxId: 'sbx_old', retainUntil: 1_795_600_000_000 },
  actions: ['open_saved_work', 'dismiss']
})

describe('Needs-you: a kept old disk', () => {
  afterEach(() => {
    cleanup()
    call.mockClear()
  })

  it('dismisses that disk for its workspace', async () => {
    const { result } = renderHook(() => useCloudBotNeedsYou(() => {}))
    await act(async () => result.current.handlers.act(KEPT, 'dismiss'))
    expect(call).toHaveBeenCalledWith('dismissHandbackSaved', {
      workspaceId: 'cbw_0123456789abcdef01234567',
      body: { v: 1, requestId: 'req_dismiss_1', sandboxId: 'sbx_old' }
    })
  })
})

describe('Needs-you keys', () => {
  it('tell apart two kept disks in one run', async () => {
    const { needsYouItemKey } = await import('./CloudBotNeedsYouList')
    const second = { ...KEPT, saved: { sandboxId: 'sbx_older', retainUntil: 1_795_600_000_000 } }
    expect(needsYouItemKey(KEPT)).not.toBe(needsYouItemKey(second))
  })
})
