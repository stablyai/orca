import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotToolProblem } from '../../../../shared/bot-tools'
import { DesktopRuntimeSenderLifecycle } from '../../../ipc/runtime-client/desktop-runtime-sender-lifecycle'
import type { RpcContext } from '../core'
import { MCP_SERVER_METHODS } from './mcp-servers'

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
vi.mock('./bots-tools-home', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toolsHomeFor: async () => ({})
}))
vi.mock('../../../mcp-servers/mcp-host-list-launch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mcpServerProblemTargets: async () => ({ ids: new Map([['linear', 'id-1']]), names: ['linear'] })
}))
vi.mock('../../../mcp-servers/mcp-host-list-folder', () => ({ mcpHostListFolder: () => '/x' }))
vi.mock('../../../bots/bot-tools-revision', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botToolsEpoch: () => 0
}))

const problems = MCP_SERVER_METHODS.find((method) => method.name === 'mcpServers.problems')!

/** A window's renderer: the document lifecycle main watches to retire its requests. */
function window(id: number): WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lifecycle reads only id and its events.
  return Object.assign(new EventEmitter(), { id }) as unknown as WebContents
}

let lifecycle: DesktopRuntimeSenderLifecycle

/** As runtime:subscribe dispatches a window's request: its signal ends with the window's document. */
function askFrom(sender: WebContents): Promise<unknown> {
  const request = new AbortController()
  lifecycle.subscriptionsFor(sender).set(`${sender.id}`, request)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked check reads nothing of the runtime.
  const context = {
    runtime: {},
    signal: request.signal,
    connectionId: lifecycle.connectionIdFor(sender)
  } as unknown as RpcContext
  return problems.handler({ ids: ['id-1'] }, context)
}

beforeEach(() => {
  check.signals = []
  lifecycle = new DesktopRuntimeSenderLifecycle({ cleanupSubscriptionsForConnection: () => {} })
})

describe('mcpServers.problems over a window’s subscription', () => {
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
    await expect(kept).resolves.toEqual({ problems: { 'id-1': { kind: 'sign-in' } } })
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
})
