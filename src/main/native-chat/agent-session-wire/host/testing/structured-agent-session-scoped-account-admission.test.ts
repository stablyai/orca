import { afterEach, expect, it, vi } from 'vitest'
import { admitCodexTurnPermission } from '../../../../codex/structured/turns/codex-structured-turn-permission'
import { agentSessionAccountHomePath } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const home = (account: string) => ({ variable: 'CODEX_HOME' as const, path: `/fixture/${account}` })
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

async function openScopedChat() {
  let selected = 'a'
  let childWork: AgentChildWorkView[] = []
  const current = (rig = await createQueuedMessageTestRig({
    restartable: true,
    acquiredAccountHome: () => home(selected),
    hostDeps: {
      statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork },
      launchAccountHome: async ({ accountOverride }) =>
        home(accountOverride?.kind === 'managed' ? accountOverride.id : 'a')
    }
  }))
  const { host, store } = current
  const { conversationDelivery, runtimeState, sessions } = host.collaboratorsForTests()
  const child = () => sessions.get(SESSION)!.child
  const writes: (string | null)[] = []
  let beforeAdmission: (() => Promise<void>) | undefined
  current.dispatch.mockImplementation(async ({ admitFreshInput }) => {
    const before = beforeAdmission
    beforeAdmission = undefined
    await before?.()
    await admitCodexTurnPermission({ connection: { request: vi.fn() } }, admitFreshInput, () => {
      writes.push(agentSessionAccountHomePath(child()?.accountHome ?? null))
      return { kind: 'sent', response: Promise.resolve() }
    })
    return { state: 'admitted' }
  })
  const idle = () =>
    eventually(() => expect(conversationDelivery.loop.isRunning(SESSION)).toBe(false))
  await current.settleAccepted(await current.workingSend(), 'warmup')
  await idle()
  expect(writes).toEqual(['/fixture/a'])
  return {
    child,
    idle,
    runtimeState,
    writes,
    send: current.send,
    oweWake: () => {
      childWork = [
        childRecord({ id: 'task-a', kind: 'command', state: 'done', settledAt: NOW + 1 })
      ]
    },
    selectAccount: (id: string) =>
      host.serialize(SESSION, async () => {
        await store.updateRecord(SESSION, {
          kind: 'account-override',
          account: { kind: 'managed', id },
          now: NOW
        })
        selected = id
      }),
    rename: () => store.setConversationName(SESSION, 'Renamed'),
    beforeAdmission: (run: () => Promise<void>) => {
      beforeAdmission = run
    }
  }
}

it('keeps the old child when it gains owed work during an account-driven stop', async () => {
  const chat = await openScopedChat()
  const old = chat.child()
  chat.beforeAdmission(async () => {
    await chat.selectAccount('b')
    const flush = chat.runtimeState.flushEventSink.bind(chat.runtimeState)
    vi.spyOn(chat.runtimeState, 'flushEventSink').mockImplementationOnce(async (...args) => {
      const flushed = await flush(...args)
      chat.oweWake()
      return flushed
    })
  })
  expect(await chat.send('use the selected account').result).toMatchObject({ ok: true })
  await chat.idle()
  expect(chat.child()).toBe(old)
  expect(chat.child()?.close).toBeUndefined()
  expect(chat.writes).toEqual(['/fixture/a'])
})

it('delivers queued input on the same child after its saved account choice is reloaded', async () => {
  const chat = await openScopedChat()
  await chat.selectAccount('a')
  const old = chat.child()
  chat.beforeAdmission(async () => {
    await chat.rename()
  })
  expect(await chat.send('keep the same account').result).toMatchObject({ ok: true })
  await eventually(() => expect(chat.writes).toEqual(['/fixture/a', '/fixture/a']))
  expect(chat.child()).toBe(old)
})
