import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { FeishuConnection } from './feishu-connection'
import { FeishuInbox } from './feishu-inbox'
import { removeFeishuLocal } from './feishu-local-remove'
import type { FeishuStore } from './feishu-store-ops'
import type { FeishuTransport } from './feishu-transport'

it('starts clearing receipt reactions before stopping and deleting the binding', async () => {
  const controller = new AbortController()
  const clearReactions = vi.fn(async () => {
    expect(controller.signal.aborted).toBe(false)
  })
  const stop = vi.fn(async () => controller.abort())
  const remove = vi.fn(async () => {})
  const connection = {
    binding: { account: 'account' },
    clearReactions,
    stop
  }
  const inbox = { remove }
  const failedRemovals = new Set<string>()

  await removeFeishuLocal(
    {
      opening: Promise.resolve(),
      stopping: () => false,
      active: new Map([['bot', connection]]),
      retiring: new Map(),
      failedRemovals,
      inbox,
      scope: 'scope',
      notify: () => {}
    },
    'bot'
  )

  expect(clearReactions.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[0])
  expect(stop.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0])
  expect(failedRemovals.size).toBe(0)
})

it('stops and keeps the binding when receipt reaction cleanup fails', async () => {
  const clearReactions = vi.fn(async () => {
    throw new Error('reaction cleanup failed')
  })
  const stop = vi.fn(async () => {})
  const remove = vi.fn(async () => {})
  const connection = {
    binding: { account: 'account' },
    clearReactions,
    stop
  }
  const inbox = { remove }
  const failedRemovals = new Set<string>()
  const active = new Map([['bot', connection]])

  await expect(
    removeFeishuLocal(
      {
        opening: Promise.resolve(),
        stopping: () => false,
        active,
        retiring: new Map(),
        failedRemovals,
        inbox,
        scope: 'scope',
        notify: () => {}
      },
      'bot'
    )
  ).rejects.toThrow('reaction cleanup failed')
  expect(stop).toHaveBeenCalledOnce()
  expect(remove).not.toHaveBeenCalled()
  expect(failedRemovals.has('bot')).toBe(true)
  expect(active.get('bot')).toBe(connection)
})

it('stops after the bounded cleanup timeout and keeps the binding when abort follows', async () => {
  vi.useFakeTimers()
  try {
    const controller = new AbortController()
    const clearReactions = vi.fn(() => {
      expect(controller.signal.aborted).toBe(false)
      return new Promise<void>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(new Error('reaction cleanup aborted')),
          { once: true }
        )
      })
    })
    const stop = vi.fn(async () => controller.abort())
    const remove = vi.fn(async () => {})
    const connection = {
      binding: { account: 'account' },
      clearReactions,
      stop
    }
    const failedRemovals = new Set<string>()
    const active = new Map([['bot', connection]])

    const removal = removeFeishuLocal(
      {
        opening: Promise.resolve(),
        stopping: () => false,
        active,
        retiring: new Map(),
        failedRemovals,
        inbox: { remove },
        scope: 'scope',
        notify: () => {}
      },
      'bot'
    )
    const rejection = expect(removal).rejects.toThrow('Feishu reaction cleanup timed out')

    await vi.advanceTimersByTimeAsync(30_000)
    await rejection
    await Promise.resolve()
    expect(clearReactions.mock.invocationCallOrder[0]).toBeLessThan(
      stop.mock.invocationCallOrder[0]
    )
    expect(stop).toHaveBeenCalledOnce()
    expect(remove).not.toHaveBeenCalled()
    expect(failedRemovals.has('bot')).toBe(true)
    expect(active.get('bot')).toBe(connection)
  } finally {
    vi.useRealTimers()
  }
})

it('cleans reactions again on the same connection after stop aborted its signal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-remove-retry-'))
  const inbox = new FeishuInbox(join(dir, 'inbox.sqlite'))
  try {
    const added = inbox.add('scope', 'bot', { appId: 'cli_example', sealedSecret: 'sealed' })
    inbox.pair('scope', added, {
      chat_type: 'p2p',
      message_type: 'text',
      sender_id: 'ou_owner',
      chat_id: 'oc_private',
      message_id: 'om_pair',
      event_id: 'pair',
      create_time: '1800000000000',
      content: 'pair'
    })
    const [binding] = inbox.bindings('scope')
    inbox.accept(binding, {
      chat_type: 'p2p',
      message_type: 'text',
      sender_id: 'ou_owner',
      chat_id: 'oc_private',
      message_id: 'om_reaction',
      event_id: 'reaction',
      create_time: '1800000000001',
      content: 'hello'
    })
    inbox.finishReply(added.account, 'om_reaction', false)
    expect(inbox.startReaction(added.account, 'om_reaction', Date.now())).toBe(true)
    inbox.reactionAdded(added.account, 'om_reaction', 'reaction_1')

    const signals: (AbortSignal | undefined)[] = []
    let attempts = 0
    const removeReaction = vi.fn<NonNullable<FeishuTransport['removeReaction']>>(
      async (_mid, _reactionId, signal) => {
        attempts += 1
        signals.push(signal)
        signal?.throwIfAborted()
        if (attempts === 1) {
          throw new Error('temporary reaction cleanup failure')
        }
      }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connection cleanup reads only removeReaction.
    const transport = { removeReaction } as unknown as FeishuTransport
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup reads only connection transport and inbox.
    const runtime = {
      notifyBotsChanged: () => {}
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
    const store = inbox as unknown as FeishuStore
    const connection = new FeishuConnection(runtime, store, 'scope', binding)
    Object.defineProperty(connection, 'transport', { value: Promise.resolve(transport) })
    const active = new Map([['bot', connection]])
    const failedRemovals = new Set<string>()
    const context = {
      opening: Promise.resolve(),
      stopping: () => false,
      active,
      retiring: new Map<string, Promise<void>>(),
      failedRemovals,
      inbox: store,
      scope: 'scope',
      notify: () => {}
    }

    await expect(removeFeishuLocal(context, 'bot')).rejects.toThrow(
      'Feishu reactions could not be removed'
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test reads the connection's real listener signal.
    const connectionSignal = (connection as unknown as { signal: AbortSignal }).signal
    expect(connectionSignal.aborted).toBe(true)
    expect(active.get('bot')).toBe(connection)
    expect(failedRemovals.has('bot')).toBe(true)
    expect(inbox.bindings('scope')).toHaveLength(1)

    await expect(removeFeishuLocal(context, 'bot')).resolves.toBeUndefined()
    expect(removeReaction).toHaveBeenCalledTimes(2)
    expect(signals[0]?.aborted).toBe(false)
    expect(signals[1]?.aborted).toBe(false)
    expect(signals[1]).not.toBe(connectionSignal)
    expect(inbox.bindings('scope')).toHaveLength(0)
    expect(active.has('bot')).toBe(false)
    expect(failedRemovals.has('bot')).toBe(false)
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('force-removes a bot whose earlier reaction cleanup failed', async () => {
  const clearReactions = vi.fn(async () => {
    throw new Error('reaction cleanup failed')
  })
  const stop = vi.fn(async () => {})
  const remove = vi.fn(async () => {})
  const connection = { binding: { account: 'account' }, clearReactions, stop }
  const active = new Map([['bot', connection]])
  const failedRemovals = new Set(['bot'])
  const retiring = new Map<string, Promise<void>>()

  await expect(
    removeFeishuLocal(
      {
        opening: Promise.resolve(),
        stopping: () => false,
        active,
        retiring,
        failedRemovals,
        inbox: { remove },
        scope: 'scope',
        notify: () => {}
      },
      'bot',
      { force: true }
    )
  ).resolves.toBeUndefined()

  expect(stop).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledWith('scope', 'bot', 'account')
  expect(active.has('bot')).toBe(false)
  expect(failedRemovals.has('bot')).toBe(false)
})

it('force-removes a bot while its earlier removal is still retiring', async () => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const clearReactions = vi.fn(async () => {})
  const stop = vi.fn(async () => {})
  const remove = vi.fn(async () => {})
  const connection = { binding: { account: 'account' }, clearReactions, stop }
  const active = new Map([['bot', connection]])
  const retiring = new Map([['bot', pending]])
  const failedRemovals = new Set<string>()

  const removal = removeFeishuLocal(
    {
      opening: Promise.resolve(),
      stopping: () => false,
      active,
      retiring,
      failedRemovals,
      inbox: { remove },
      scope: 'scope',
      notify: () => {}
    },
    'bot',
    { force: true }
  )
  await Promise.resolve()
  expect(remove).not.toHaveBeenCalled()
  release()
  await expect(removal).resolves.toBeUndefined()
  expect(remove).toHaveBeenCalledWith('scope', 'bot', 'account')
  expect(active.has('bot')).toBe(false)
  expect(retiring.has('bot')).toBe(false)
})
