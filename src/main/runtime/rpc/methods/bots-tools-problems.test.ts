import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotToolProblem } from '../../../../shared/bot-tools'
import type { Bot } from '../../../../shared/bot-types'
import { botHomeFolder } from '../../../bots/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/bot-tools-revision'
import { DesktopRuntimeSenderLifecycle } from '../../../ipc/runtime-client/desktop-runtime-sender-lifecycle'
import type { RpcContext } from '../core'
import { BOT_TOOLS_METHODS } from './bots-tools'

const check = vi.hoisted(() => {
  const state: {
    signals: AbortSignal[]
    finish: (problems: Record<string, BotToolProblem>) => void
  } = { signals: [], finish: () => {} }
  return state
})

vi.mock('../../../bots/bot-tools-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botToolProblems: (_home: unknown, options: { signal: AbortSignal }) => {
    check.signals.push(options.signal)
    return new Promise((resolve, reject) => {
      check.finish = resolve
      options.signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
    })
  }
}))
vi.mock('../../../bots/bot-tools-file', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readBotToolServers: async () => []
}))

type Method = (typeof BOT_TOOLS_METHODS)[number]
const byName = <N extends Method['name']>(name: N) =>
  BOT_TOOLS_METHODS.find((method): method is Extract<Method, { name: N }> => method.name === name)!
const problems = byName('bots.tools.problems')
const cancelProblems = byName('bots.tools.cancelProblems')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only id, agent and folder.
const BOT = { id: 'scout', agent: 'grok', folder: 'scout' } as unknown as Bot

/** A window's renderer: the document lifecycle main watches to retire its requests. */
function window(id: number): WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lifecycle reads only id and its events.
  return Object.assign(new EventEmitter(), { id }) as unknown as WebContents
}

let lifecycle: DesktopRuntimeSenderLifecycle

function contextOf(fields: Partial<RpcContext>): RpcContext {
  const runtime = { bots: { assertEnabled: () => {}, list: () => [BOT] } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only runtime.bots.
  return { runtime, ...fields } as unknown as RpcContext
}

/** As runtime:subscribe dispatches a window's request: its signal ends with the window's document. */
function askFrom(sender: WebContents): Promise<unknown> {
  const request = new AbortController()
  lifecycle.subscriptionsFor(sender).set(`${sender.id}`, request)
  const context = contextOf({
    signal: request.signal,
    connectionId: lifecycle.connectionIdFor(sender)
  })
  return problems.handler({ botId: BOT.id }, context)
}

beforeEach(() => {
  check.signals = []
  lifecycle = new DesktopRuntimeSenderLifecycle({ cleanupSubscriptionsForConnection: () => {} })
})

describe('bots.tools.problems over a window’s subscription', () => {
  it('keeps running for a window still waiting when another window goes', async () => {
    const settings = window(1)
    const chat = window(2)
    const gone = askFrom(settings)
    const kept = askFrom(chat)
    await vi.waitFor(() => expect(check.signals).toHaveLength(1))

    settings.emit('render-process-gone')
    await expect(gone).rejects.toThrow('stopped')
    expect(check.signals[0]!.aborted).toBe(false)

    check.finish({ linear: { kind: 'sign-in' } })
    await expect(kept).resolves.toEqual({ problems: { linear: { kind: 'sign-in' } } })
  })

  it('stops the check once the last waiting window goes', async () => {
    const closed = window(1)
    const reloaded = window(2)
    const first = askFrom(closed)
    const second = askFrom(reloaded)
    await vi.waitFor(() => expect(check.signals).toHaveLength(1))

    closed.emit('destroyed')
    expect(check.signals[0]!.aborted).toBe(false)
    reloaded.emit('did-navigate')
    expect(check.signals[0]!.aborted).toBe(true)
    await expect(first).rejects.toThrow('stopped')
    await expect(second).rejects.toThrow('stopped')
  })

  it('lets a phone that cancels drop only its own wait', async () => {
    const settings = window(1)
    const kept = askFrom(settings)
    const phone = contextOf({ connectionId: 'phone' })
    const left = problems.handler({ botId: BOT.id }, phone)
    await vi.waitFor(() => expect(check.signals).toHaveLength(1))

    cancelProblems.handler({ botId: BOT.id }, phone)
    await expect(left).rejects.toThrow('stopped')
    expect(check.signals[0]!.aborted).toBe(false)

    check.finish({})
    await expect(kept).resolves.toEqual({ problems: {} })
  })

  it('starts a fresh check for a request after a tools write, leaving the earlier wait running', async () => {
    const earlier = window(1)
    const before = askFrom(earlier)
    await vi.waitFor(() => expect(check.signals).toHaveLength(1))

    advanceBotToolsEpoch(botHomeFolder(BOT))
    const after = askFrom(window(2))
    await vi.waitFor(() => expect(check.signals).toHaveLength(2))
    expect(check.signals[0]!.aborted).toBe(false)

    check.finish({ linear: { kind: 'sign-in' } })
    await expect(after).resolves.toEqual({ problems: { linear: { kind: 'sign-in' } } })
    earlier.emit('destroyed')
    await expect(before).rejects.toThrow('stopped')
  })
})
