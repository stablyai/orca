import { afterEach, expect, it, vi } from 'vitest'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createBotContextRig } from '../chats/bot-context-rig.test-fixture'

const SOUL = '# Pip\n\nKeep status updates to three lines.\n'
const NEW_SOUL = '# Pip\n\nInclude the deploy SHA in every update.\n'
const MEMORY = ['- 2026-11-01 canary runs on Tuesdays', '- 2026-11-01 releases are cut by hand', '']
const WORDS = 'work on this'

let chat: Awaited<ReturnType<typeof createBotContextRig>>

afterEach(() => chat.rig.dispose())

const start = async () => {
  chat = await createBotContextRig({ soul: SOUL, memory: MEMORY.join('\n') })
  await chat.send()
  expect(await chat.send()).toBe(WORDS)
}

it.each([
  ['the next send', false],
  ['a restart', true]
])('tells again what a withdrawn send told, after %s', async (_after, restart) => {
  await start()
  chat.write('SOUL.md', NEW_SOUL)
  chat.write('MEMORY.md', [...MEMORY, '- 2026-11-02 freeze starts Friday', ''].join('\n'))
  chat.write('memory/deploys.md', '- 2026-11-02 use the blue pool\n')
  chat.bot.name = 'Pipkin'
  const told = [
    NEW_SOUL.trim(),
    'freeze starts Friday',
    'Pipkin',
    // memory/ is watched only while Orca runs, so a restart takes it as seen.
    ...(restart ? [] : ['memory/deploys.md'])
  ]
  const withdrawn = await chat.send('withdrawn')
  if (restart) {
    await chat.restart()
  }
  const retry = await chat.send()
  for (const part of told) {
    expect(withdrawn).toContain(part)
    expect(retry).toContain(part)
  }
  expect(await chat.send()).toBe(WORDS)
})

it('tells it again when the agent dies before acknowledging the send', async () => {
  await start()
  chat.write('SOUL.md', NEW_SOUL)
  const lost = await chat.rig.workingSend({
    fence: chat.rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
  })
  await vi.waitFor(async () =>
    expect((await chat.rig.submission(lost))?.handedOverAt).toBeDefined()
  )
  const child = chat.rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.child!
  await chat.rig.host.handleAdapterEvent({
    type: 'ended',
    sessionId: HOST_TEST_SESSION,
    fence: child.fence,
    acquisitionGeneration: child.generation!,
    cause: 'unexpected-exit',
    reason: 'connection lost'
  })
  expect(await chat.send()).toContain(NEW_SOUL.trim())
  expect(await chat.send()).toBe(WORDS)
})

it('tells it again when nobody can say whether an admitted send reached the agent', async () => {
  await start()
  chat.write('SOUL.md', NEW_SOUL)
  expect(await chat.send('unknown')).toContain(NEW_SOUL.trim())
  expect(await chat.send()).toContain(NEW_SOUL.trim())
  expect(await chat.send()).toBe(WORDS)
})
