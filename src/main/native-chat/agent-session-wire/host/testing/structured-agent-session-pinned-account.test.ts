import { afterEach, expect, it } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { releaseIdleChatsOnOtherAccount } from '../structured-agent-session-account-switch'
import { claudeLaunchAccountHomeHonouringPin } from '../../../../claude/structured/launch/claude-pinned-launch-account-home'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const home = (path: string) => ({ variable: 'CLAUDE_CONFIG_DIR', path })

/** A Claude chat whose launch is pinned to account A (`plugin`) or follows the host (`host`); only the
 *  Claude process is scripted. The host's account check is the production composition. */
async function claudeChat(source: 'plugin' | 'host') {
  let selected = '/homes/a'
  const launchHome = () => (source === 'plugin' ? '/homes/a' : selected)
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
  current.host.deps.launchAccountHome = (record) =>
    claudeLaunchAccountHomeHonouringPin(record, async () => home(selected))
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

it('keeps a pinned agent on its account across a host switch and the sends after it', async () => {
  const chat = await claudeChat('plugin')
  const before = chat.starts()
  await chat.switchHostTo('/homes/b')
  for (const item of ['two', 'three', 'four']) {
    await chat.turn(item)
  }
  expect(chat.starts() - before).toBe(0)
  expect(chat.childHome()).toMatchObject({ path: '/homes/a' })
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
