import { describe, expect, it } from 'vitest'
import { Type } from '../../../../../shared/rpc-contract/browser/browser-interaction-params'
import { RemoteBrowserInputQueue } from './remote-browser-input-queue'
import {
  dispatchRemoteTypingBatch,
  type PendingRemoteTypingBatch,
  type RemoteTypingBatchRpcSender
} from './use-remote-browser-typing-batch'

describe('dispatchRemoteTypingBatch', () => {
  it('merges queued printable characters into a schema-valid browser.type input call and preserves Enter order', async () => {
    const queue = new RemoteBrowserInputQueue()
    const calls: { method: string; params: unknown }[] = []
    let markFirstStarted: () => void = () => {}
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve
    })
    let releaseFirst: () => void = () => {}
    let resolveEnter: () => void = () => {}
    const enterDone = new Promise<void>((resolve) => {
      resolveEnter = resolve
    })
    const sendRpc: RemoteTypingBatchRpcSender = async (_target, method, params) => {
      calls.push({ method, params })
      if (calls.length === 1) {
        markFirstStarted()
        await new Promise<void>((done) => {
          releaseFirst = done
        })
      }
      return { ok: true }
    }
    const lane = queue.latest<PendingRemoteTypingBatch>({
      merge: (pending, next) =>
        pending?.target.environmentId === next.target.environmentId &&
        pending.pageId === next.pageId &&
        pending.operationToken.generation === next.operationToken.generation
          ? { ...next, text: pending.text + next.text }
          : next,
      send: (batch) =>
        dispatchRemoteTypingBatch({
          batch,
          runtimeWorktree: 'wt-1',
          isCurrentRemoteOperationToken: () => true,
          sendRpc
        })
    })
    const base = {
      target: { kind: 'environment' as const, environmentId: 'env-batch-valid' },
      pageId: 'page-1',
      operationToken: {
        generation: 1,
        tabId: 'tab-1',
        environmentId: 'env-batch-valid',
        remotePageId: 'page-1'
      }
    }

    lane.push({ ...base, text: 'h' })
    await firstStarted
    for (const ch of ['e', 'l', 'l', 'o']) {
      lane.push({ ...base, text: ch })
    }
    queue.enqueue(async () => {
      await sendRpc(base.target, 'browser.keypress', {
        worktree: 'wt-1',
        page: 'page-1',
        key: 'Enter'
      })
      resolveEnter()
    })
    releaseFirst()
    await enterDone

    expect(calls.map((c) => c.method)).toEqual([
      'browser.keypress',
      'browser.type',
      'browser.keypress'
    ])
    expect(calls[0]?.params).toEqual({ worktree: 'wt-1', page: 'page-1', key: 'h' })
    expect(calls[1]?.params).toEqual({ worktree: 'wt-1', page: 'page-1', input: 'ello' })
    expect(Type.safeParse(calls[1]?.params).success).toBe(true)
    expect(calls[2]?.params).toEqual({ worktree: 'wt-1', page: 'page-1', key: 'Enter' })
  })

  it('falls back to per-character browser.keypress when an older host rejects browser.type with browser_use_disabled', async () => {
    const calls: { method: string; params: unknown }[] = []
    const sendRpc: RemoteTypingBatchRpcSender = async (_target, method, params) => {
      calls.push({ method, params })
      if (method === 'browser.type') {
        throw Object.assign(new Error('Browser Use is turned off by your team.'), {
          code: 'browser_use_disabled'
        })
      }
      return { ok: true }
    }
    const batch: PendingRemoteTypingBatch = {
      target: { kind: 'environment', environmentId: 'env-older-policy-host' },
      pageId: 'page-1',
      operationToken: {
        generation: 1,
        tabId: 'tab-1',
        environmentId: 'env-older-policy-host',
        remotePageId: 'page-1'
      },
      text: 'hi'
    }
    await dispatchRemoteTypingBatch({
      batch,
      runtimeWorktree: 'wt-1',
      isCurrentRemoteOperationToken: () => true,
      sendRpc
    })
    await dispatchRemoteTypingBatch({
      batch: { ...batch, text: 'ok' },
      runtimeWorktree: 'wt-1',
      isCurrentRemoteOperationToken: () => true,
      sendRpc
    })

    expect(calls.map((c) => c.method)).toEqual([
      'browser.type',
      'browser.keypress',
      'browser.keypress',
      'browser.keypress',
      'browser.keypress'
    ])
    expect(calls[1]?.params).toEqual({ worktree: 'wt-1', page: 'page-1', key: 'h' })
    expect(calls[2]?.params).toEqual({ worktree: 'wt-1', page: 'page-1', key: 'i' })
  })
})
