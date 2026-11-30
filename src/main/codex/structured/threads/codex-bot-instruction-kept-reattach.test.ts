import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'
import { recordStartedHandle } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-provider-answer'
import {
  NOW,
  openedContext,
  recordInstallation,
  root,
  SNAPSHOT,
  store
} from './codex-bot-instruction-installation.test-support'

const SESSION = 'release-chat'
const handle = codexProviderHandle('native-release')

/** Reattaches to the chat's kept app-server (the daemon kept it across an Orca restart). */
async function reattach(keptTurn: 'inProgress' | 'completed') {
  const order: string[] = []
  let closed = false
  const request = vi.fn<CodexAppServerConnection['request']>(async (method, params, options) => {
    order.push(method)
    const response =
      method === 'initialize'
        ? { userAgent: 'codex-cli/0.167.1 scripted' }
        : method === 'thread/resume'
          ? { thread: { id: handle.nativeId }, model: 'test-model', serviceTier: null }
          : method === 'thread/turns/list' && params?.threadId === handle.nativeId
            ? { data: [{ id: 'kept-turn', status: keptTurn, items: [] }] }
            : method === 'skills/list'
              ? { data: [] }
              : {}
    options?.onReply?.(response)
    return response
  })
  const sink: StructuredAgentSessionEventSink = {
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {}
  }
  const adapter = new CodexStructuredSessionAdapter({
    requestTimeoutMs: 1000,
    readProcessStartTime: async () => NOW,
    resolveLaunch: async () => ({
      command: 'scripted-codex',
      args: [],
      cwd: root,
      codexHome: join(root, 'codex'),
      resumeThreadId: handle.nativeId,
      developerInstructions: SNAPSHOT.text,
      instructionInstallation: { store, snapshot: SNAPSHOT, account: '/isolated/codex' }
    }),
    openConnection: async () => ({
      pid: 4242,
      get closed() {
        return closed
      },
      relay: {
        reattached: true,
        ownServer: true,
        releaseOutput: () => order.push('releaseOutput'),
        endedWork: () => undefined,
        openWork: () => undefined,
        keep: async () => {}
      },
      request,
      notify: () => {},
      respond: () => {},
      respondWithError: () => {},
      close: async () => {
        closed = true
        return true
      }
    })
  })
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  const signal = new AbortController().signal
  try {
    const acquired = await adapter.acquire({
      identity: {
        sessionId: SESSION,
        workspaceId: 'folder:release',
        hostId: 'local',
        agent: 'codex',
        providerHandle: handle
      },
      fence,
      spawnToken: 'spawn-1',
      signal,
      events: sink
    })
    const acquisitionGeneration = acquired.acquisitionGeneration!
    const outcome = await adapter.open({ sessionId: SESSION, fence, acquisitionGeneration, signal })
    // As the host does once open answers: the new handle, with any installed receipt.
    expect(
      await recordStartedHandle(openedContext(), {
        ...outcome,
        sessionId: SESSION,
        fence,
        acquisitionGeneration
      })
    ).toBe(true)
    return { outcome, order, acquisitionGeneration }
  } finally {
    await adapter.releaseAcquisition({ sessionId: SESSION })
  }
}

const injections = (order: string[]) => order.filter((method) => method === 'thread/inject_items')

it('leaves an active kept turn alone at reattach and keeps the chat unbound', async () => {
  await recordInstallation()
  const delivered = store.getRecord(SESSION)!.instructionPolicy!
  expect(delivered.state).toBe('delivered')
  const { outcome, order, acquisitionGeneration } = await reattach('inProgress')

  expect(injections(order)).toEqual([])
  expect(outcome.instructionPolicy).toBeUndefined()
  // The earlier receipt stays as it was, for an earlier generation, so it doesn't bind the
  // reattached child: a send gets the recovery notice until an idle start installs again.
  expect(store.getRecord(SESSION)!.instructionPolicy).toEqual(delivered)
  expect(delivered.generation).not.toBe(acquisitionGeneration)
  expect(order).toContain('releaseOutput')
})

it('restates the instructions once per idle reattach, before the kept output flows', async () => {
  await recordInstallation()
  for (const _attempt of [1, 2]) {
    const { outcome, order } = await reattach('completed')
    // A matching receipt and the same process don't prove the thread still holds them.
    expect(injections(order)).toHaveLength(1)
    expect(order.indexOf('thread/inject_items')).toBeLessThan(order.indexOf('releaseOutput'))
    expect(outcome.instructionPolicy).toMatchObject({
      state: 'delivered',
      nativeId: 'native-release'
    })
  }
})
