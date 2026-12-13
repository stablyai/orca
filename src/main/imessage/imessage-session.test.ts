import { expect, it, vi } from 'vitest'
import {
  BotIMessageSetup,
  type IMessageManagement
} from '../../shared/rpc-contract/bots-connector-setup-params'
import type { IMessageAccess } from '../../shared/connector-imessage-contract'
import { fixture, start } from './self-chat.test-fixture'
import { disconnect } from './imessage-state'
import { workerCommands } from './imessage-worker'
import { createIMessageSession, openMessages } from './imessage-session'

vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))
const launches = vi.hoisted((): string[][] => [])
vi.mock('@orca/process-host', () => ({
  runProcess: async ({ program, args }: { program: string; args: string[] }) => {
    launches.push([program, ...args])
    return { code: 0, timedOut: false }
  }
}))

async function harness(dedicated = false, beforeCheck?: () => Promise<void>) {
  const { reader, writer, add, restart } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  const botId = 'scout'
  const target = { ...reader.target, botId }
  if (dedicated) {
    writer.exec(
      "UPDATE chat SET chat_identifier='owner@example.test',guid='dedicated'; UPDATE handle SET id='owner@example.test' WHERE ROWID=1"
    )
  }
  const setup = dedicated
    ? {
        ...target,
        address: 'owner@example.test',
        dedicatedAccount: target.address,
        chatGuid: 'dedicated'
      }
    : target
  const access: { automation: IMessageAccess['automation']; signedIn: boolean; readable: boolean } =
    { automation: 'allowed', signedIn: true, readable: true }
  const turns: string[] = []
  const commands = () =>
    workerCommands(
      reader.state,
      reader.path,
      async () => {
        throw new Error('unexpected reply')
      },
      () => start
    )
  let call = commands()
  async function load(first = false) {
    const { binding } = await call({ kind: 'open', setup: first ? setup : undefined })
    if (!binding) {
      throw new Error('not connected')
    }
    return createIMessageSession(binding, {
      accounts: async (allow) => {
        await beforeCheck?.()
        return {
          automation: allow && access.automation === 'ask' ? 'allowed' : access.automation,
          accounts: access.signedIn ? [{ id: target.accountId, address: target.address }] : []
        }
      },
      bot: () => ({ id: botId, name: 'Scout', agent: 'claude', paused: false, members: [] }),
      readable: async () => access.readable,
      changed: () => {},
      openMessages,
      seam: {
        signal: new AbortController().signal,
        watch: () => () => {},
        linkedChat: () => null,
        start: async (_, conversation, _id, input) => {
          turns.push(input.prompt)
          return { conversation, initial: { outcome: 'accepted' } }
        },
        answer: async () => {
          throw new Error('unexpected answer')
        },
        send: async () => {
          throw new Error('unexpected continuation')
        },
        cancel: async () => {
          throw new Error('unexpected cancellation')
        }
      },
      host: () => ({}),
      journal: () => null,
      call,
      now: () => start
    })
  }
  let session = await load(true)
  const state = () => session.state("Maya's MacBook")
  const manage = (operation: IMessageManagement['operation'], generation = state().generation) => {
    const action = BotIMessageSetup.parse({ action: 'manage', operation, generation, botId })
    if (action.action !== 'manage') {
      throw new Error('not a management operation')
    }
    return session.manage(action)
  }
  const reboot = async () => {
    session.stop()
    restart()
    call = commands()
    session = await load()
  }
  return {
    manage,
    state,
    add,
    access,
    turns,
    reboot,
    poll: () => session.poll(),
    restore: () => call({ kind: 'open' })
  }
}

it.each([false, true])(
  'fences paused and removed conversations across restart, separate=%s',
  async (dedicated) => {
    const h = await harness(dedicated)
    await h.poll()
    expect(h.state()).toMatchObject({
      status: 'connected',
      dedicated,
      address: 'self@example.test'
    })
    await h.manage('open')
    expect(launches.at(-1)).toEqual([
      '/usr/bin/open',
      '-b',
      'com.apple.MobileSMS',
      dedicated ? 'sms:owner%40example.test' : 'sms:self%40example.test'
    ])
    const old = h.state().generation
    await h.manage('pause')
    h.add('while paused', 0)
    await h.reboot()
    await h.poll()
    expect(h.state().status).toBe('paused')
    await h.manage('resume')
    await expect(h.manage('remove', old)).rejects.toThrow('IMESSAGE_CONNECTION_CHANGED')
    h.add('after resume', 0)
    await h.poll()
    expect(h.turns).toEqual(['after resume'])
    await h.manage('remove')
    expect((await h.restore()).binding).toBeUndefined()
  }
)

it('requires Automation and disk access before resuming from a new checkpoint', async () => {
  const h = await harness()
  h.access.automation = 'ask'
  h.access.readable = false
  await h.poll()
  expect(h.state().status).toBe('permission')
  await h.manage('allow')
  expect(h.state().status).toBe('permission')
  h.add('without permission', 0)
  h.access.readable = true
  await h.manage('allow')
  expect(h.state().status).toBe('connected')
  h.access.automation = 'allowed'
  await h.poll()
  expect(h.turns).toEqual([])
})

it('blocks admission on sign-out and opens Messages without a recipient to sign back in', async () => {
  const h = await harness(true)
  await h.poll()
  h.access.signedIn = false
  h.add('after sign-out', 0)
  await h.poll()
  expect(h.state().status).toBe('signed-out')
  await h.manage('open')
  expect(launches.at(-1)).toEqual(['/usr/bin/open', '-b', 'com.apple.MobileSMS'])
  h.access.signedIn = true
  await h.manage('refresh')
  h.add('signed in again', 0)
  await h.poll()
  expect(h.turns).toEqual(['signed in again'])
})

it('discards a scanned request if paused during account verification', async () => {
  const checking = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  let block = false
  const h = await harness(false, async () => {
    if (block) {
      checking.resolve()
      await finish.promise
    }
  })
  await h.poll()
  h.add('pending verification', 0)
  block = true
  const poll = h.poll()
  await checking.promise
  await h.manage('pause')
  finish.resolve()
  await poll
  await h.manage('resume')
  await h.poll()
  expect(h.turns).toEqual([])
})

it('keeps a manual pause through a focus change and distinguishes a closed app from sign-out', async () => {
  const h = await harness()
  await h.manage('pause')
  h.access.automation = 'closed'
  await h.manage('refresh')
  expect(h.state().status).toBe('paused')
  await h.manage('resume')
  expect(h.state().status).toBe('closed')
  h.access.automation = 'allowed'
  await h.manage('refresh')
  expect(h.state().status).toBe('connected')
})
