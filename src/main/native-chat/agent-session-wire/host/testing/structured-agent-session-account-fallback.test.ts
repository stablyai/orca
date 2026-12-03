import { switchUsageLimitAccount } from '../../recovery/structured-agent-session-usage-limit-account-fallback'
import { usageLimitCutContinuable } from '../../recovery/structured-agent-session-usage-limit-disposition'
import { afterEach, expect, it } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

it('keeps the conversation and continues exactly once on the replacement account before reset', async () => {
  let clock = NOW
  let selected = 'a'
  const home = () => ({ variable: 'CODEX_HOME', path: `/homes/${selected}` })
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    acquiredAccountHome: home,
    hostDeps: { launchAccountHome: async () => home() },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      prepareAccountFallback: async () =>
        selected === 'a'
          ? async () => {
              selected = 'b'
              return true
            }
          : null,
      accountUsage: async (_provider, accountHome) => ({
        scope: JSON.stringify(accountHome),
        account: {
          key: JSON.stringify(accountHome),
          refresh: () => false,
          read: () => ({
            provider: 'codex',
            status: 'ok',
            error: null,
            updatedAt: clock,
            weekly: null,
            session: {
              usedPercent: selected === 'a' ? 100 : 10,
              resetsAt: NOW + 3_600_000,
              windowMinutes: 300,
              resetDescription: null
            }
          })
        }
      })
    }
  })
  const current = rig
  await current.settleAccepted(await current.workingSend(), 'one')
  await eventually(() =>
    expect(current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )
  await current.store.setSessionTabVisibility(SESSION, true)
  const { journal } = await current.host.conversation(SESSION)
  const original = current.store.getRecord(SESSION)!.providerHandleChain
  await appendUsageLimitedTurn(journal, {
    fence: current.store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: NOW + 3_600_000,
    at: NOW + 1
  })
  clock += 20_000
  await current.host.usageLimitContinue.tick()
  expect(selected).toBe('b')
  clock += 20_000
  await current.host.usageLimitContinue.tick()
  await current.host.usageLimitContinue.tick()
  const sends = (await journal.reads.pendingSubmissions()).filter(
    (submission) => submission.origin === 'host'
  )
  expect(sends).toHaveLength(1)
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.accountHome).toEqual({
      variable: 'CODEX_HOME',
      path: '/homes/b'
    })
  )
  expect(current.store.getRecord(SESSION)!.provider).toBe('codex')
  expect(current.store.getRecord(SESSION)!.providerHandleChain[0].handle).toEqual(
    original[0].handle
  )
})

it('does not change accounts when continuation is disabled during the open-work read', async () => {
  let enabled = true
  let selected = 'a'
  rig = await createQueuedMessageTestRig({
    usageLimitAutoContinue: {
      isEnabled: () => enabled,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      prepareAccountFallback: async () => async () => {
        selected = 'b'
        return true
      }
    }
  })
  const current = rig
  await current.settleAccepted(await current.workingSend(), 'one')
  await current.store.setSessionTabVisibility(SESSION, true)
  const { journal } = await current.host.conversation(SESSION)
  await appendUsageLimitedTurn(journal, {
    fence: current.store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: NOW + 3_600_000,
    at: NOW + 1
  })
  const cut = (await journal.reads.usageLimitCut())!
  const readingWork = Promise.withResolvers<void>()
  const finishWork = Promise.withResolvers<boolean>()
  const switched = switchUsageLimitAccount({
    id: SESSION,
    cut,
    currentCut: () => journal.reads.usageLimitCut(),
    continuable: (id, read) => usageLimitCutContinuable(current.host.deps, id, read),
    deps: {
      host: current.host.deps,
      sessions: current.host.collaboratorsForTests().sessions,
      serialize: current.host.serialize,
      readLoadedCut: () => journal.reads.usageLimitCut(),
      readSavedCut: () => journal.reads.usageLimitCut(),
      send: (params) => current.host.send({ callerKey: 'test-fallback' }, params),
      publish: () => {},
      now: () => NOW,
      agentHasOpenWork: async () => {
        readingWork.resolve()
        return finishWork.promise
      }
    }
  })
  await readingWork.promise
  enabled = false
  finishWork.resolve(false)
  expect(await switched).toBe(false)
  expect(selected).toBe('a')
})
