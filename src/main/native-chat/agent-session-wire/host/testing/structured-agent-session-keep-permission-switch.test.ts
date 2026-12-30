import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { claudeCodexAndDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function createRig(
  mode: string,
  onResolveHome?: (current: QueuedMessageTestRig) => Promise<void>,
  agents?: ReturnType<typeof claudeCodexAndDeclared>
): Promise<QueuedMessageTestRig> {
  let current: QueuedMessageTestRig | undefined
  current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      ...(agents ? { agents } : {}),
      resolveSwitchAccountHome: async () => {
        if (current && onResolveHome) {
          await onResolveHome(current)
        }
        return codexHome
      }
    }
  })
  rig = current
  await setMode(current, mode)
  return current
}

async function setMode(current: QueuedMessageTestRig, permissionMode: string): Promise<void> {
  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: current.store.getRecord(SESSION)!.lease.runtimeFence,
    permissionMode,
    now: 1_700_000_000_000
  })
}

async function openChat(current: QueuedMessageTestRig): Promise<void> {
  await current.host.conversation(SESSION)
  expect(THREAD).toBeTruthy()
}

describe('switchChatProvider keepPermissionMode', () => {
  it('keeps full-access across providers', async () => {
    const current = await createRig('full-access')
    await openChat(current)
    const outcome = await current.host.mutations.switchChatProvider(SESSION, {
      provider: 'codex',
      keepPermissionMode: true
    })
    expect(outcome.ok).toBe(true)
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('full-access')
  })

  it('keeps full-access across providers even without keepPermissionMode', async () => {
    const current = await createRig('full-access')
    await openChat(current)
    await current.host.mutations.switchChatProvider(SESSION, { provider: 'codex' })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('full-access')
  })

  it('never escalates a chat that is already at ask', async () => {
    const current = await createRig('ask')
    await openChat(current)
    await current.host.mutations.switchChatProvider(SESSION, {
      provider: 'codex',
      keepPermissionMode: true
    })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('ask')
  })

  it('keeps the mode the chat holds at commit when it was lowered while the switch was pending', async () => {
    const current = await createRig('full-access', (rigNow) => setMode(rigNow, 'ask'))
    await openChat(current)
    await current.host.mutations.switchChatProvider(SESSION, {
      provider: 'codex',
      keepPermissionMode: true
    })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('ask')
  })

  it('leaves a same-provider switch with no model a no-op', async () => {
    const current = await createRig('full-access')
    await openChat(current)
    const before = current.store.getRecord(SESSION)
    const outcome = await current.host.mutations.switchChatProvider(SESSION, {
      provider: 'claude',
      keepPermissionMode: true
    })
    expect(outcome).toMatchObject({ ok: true })
    expect(current.store.getRecord(SESSION)).toEqual(before)
  })

  it('refuses to move an Ask chat onto an agent that cannot ask before it acts', async () => {
    // Pi asks no approvals, so a switch to it would drop the chat's Ask mode.
    const current = await createRig('ask', undefined, claudeCodexAndDeclared('pi'))
    await openChat(current)
    const outcome = await current.host.mutations.switchChatProvider(SESSION, {
      provider: 'pi',
      keepPermissionMode: true
    })
    expect(outcome).toMatchObject({ ok: false, code: 'refused' })
    expect(current.store.getRecord(SESSION)).toMatchObject({
      provider: 'claude',
      permissionMode: 'ask'
    })
  })

  it('refuses a set-agent or fallback switch while a turn is still running', async () => {
    // A direct switch mid-turn would stop the running agent, so it waits for the turn instead.
    const current = await createRig('full-access')
    await openChat(current)
    await current.workingSend()
    const outcome = await current.host.mutations.switchChatProvider(SESSION, {
      provider: 'codex',
      keepPermissionMode: true
    })
    expect(outcome).toMatchObject({ ok: false, code: 'busy' })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  })
})
