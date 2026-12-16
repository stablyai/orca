import { afterEach, expect, it } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { releaseIdleChatsOnOtherAccount } from '../structured-agent-session-account-switch'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const home = (path: string) => ({ variable: 'CLAUDE_CONFIG_DIR', path })

/** A Claude chat whose launch is pinned to account A (`plugin`) or follows the host (`host`); only the
 *  Claude process is scripted. The host's account check is the production composition. */
async function claudeChat(source: 'plugin' | 'host') {
  let selected = '/homes/a'
  // A pin is a starting choice: only the first launch uses it, a later start follows the host.
  let launched = false
  const launchHome = () => (source === 'plugin' && !launched ? '/homes/a' : selected)
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    acquiredAccountHome: () => home(launchHome()),
    acquiredAccountRecipe: () => ({
      route: 'managed',
      accountId: launchHome() === '/homes/a' ? 'a' : 'b',
      home: launchHome(),
      source
    }),
    hostDeps: { statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => [] } }
  })
  rig = current
  current.host.deps.launchAccountHome = async () => home(selected)
  const idle = () =>
    eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )
  const turn = async (item: string) => {
    await current.settleAccepted(await current.workingSend(), item)
    await idle()
  }
  await turn('one')
  launched = true
  return {
    starts: () => current.starts.mock.calls.length,
    childHome: () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.accountHome,
    switchHostTo: async (path: string) => {
      selected = path
      await releaseIdleChatsOnOtherAccount(current.host, 'claude', () => true)
    },
    turn
  }
}

it('lets the host selection move a pinned agent off its pin, once and without a restart loop', async () => {
  const chat = await claudeChat('plugin')
  const before = chat.starts()
  await chat.switchHostTo('/homes/b')
  for (const item of ['two', 'three', 'four']) {
    await chat.turn(item)
  }
  expect(chat.starts() - before).toBe(1)
  expect(chat.childHome()).toMatchObject({ path: '/homes/b' })
})

it('still moves an unpinned agent to the newly selected account, once', async () => {
  const chat = await claudeChat('host')
  const before = chat.starts()
  await chat.switchHostTo('/homes/b')
  for (const item of ['two', 'three', 'four']) {
    await chat.turn(item)
  }
  expect(chat.starts() - before).toBe(1)
  expect(chat.childHome()).toMatchObject({ path: '/homes/b' })
})
