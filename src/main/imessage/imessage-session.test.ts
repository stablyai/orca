import { expect, it, vi } from 'vitest'
import {
  BotIMessageSetup,
  type IMessageManagement
} from '../../shared/rpc-contract/bots-connector-setup-params'
import type { IMessageAccess } from '../../shared/connector-imessage-contract'
import {
  admit,
  installReplyMatrix,
  start as openJournal
} from '../external-conversations/connector-reply-matrix.test-fixture'
import { sendSelfChat } from './messages-sender'
import { messagesAccounts } from './imessage-permissions'
import { fixture, start } from './self-chat.test-fixture'
import { disconnect } from './imessage-state'
import { workerCommands } from './imessage-worker'
import { createIMessageSession, openMessages } from './imessage-session'

vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))
const scripts = vi.hoisted((): string[] => [])
const launches = vi.hoisted((): string[][] => [])
vi.mock('@orca/process-host', () => ({
  runProcess: async ({ program, args }: { program: string; args: string[] }) => {
    if (program === '/usr/bin/osascript') {
      const stderr = scripts.shift() ?? ''
      return {
        code: stderr ? 1 : null,
        timedOut: !stderr || stderr === 'ORCA_SEND_STARTED',
        stdout: '',
        stderr
      }
    }
    launches.push([program, ...args])
    return { code: 0, timedOut: false }
  }
}))

installReplyMatrix()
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
  const rig = openJournal({ bot: true })
  const replies: string[] = []
  const conversations: string[] = []
  let now = start
  const commands = () =>
    workerCommands(
      reader.state,
      reader.path,
      async (recipient, text) => {
        if (scripts.length) {
          return sendSelfChat(recipient, text)
        }
        replies.push(text)
      },
      () => now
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
        linkedChat: (key) =>
          conversations.includes(key.externalId)
            ? { worktreeId: 'workspace', sessionId: 'chat-1' }
            : null,
        start: async (_, conversation, deliveryId, input) => {
          conversations.push(conversation.externalId)
          admit(rig.db, 'm1', {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: input.prompt }],
            connectorDelivery: { conversation, deliveryId, account: input.reply!.account }
          })
          turns.push(input.prompt)
          return { conversation, initial: { outcome: 'accepted' } }
        },
        answer: async () => {
          throw new Error('unexpected answer')
        },
        send: async (_, key, deliveryId, msg) => {
          admit(rig.db, `m${turns.length + 1}`, {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: msg.text }],
            connectorDelivery: { conversation: key, deliveryId, account: msg.reply!.account }
          })
          expect(key.externalId).toBe(conversations[0])
          turns.push(msg.text)
          return { outcome: 'accepted' }
        },
        cancel: async () => {
          throw new Error('unexpected cancellation')
        }
      },
      host: () => ({}),
      journal: () => rig.journal,
      call,
      now: () => now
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
    replies,
    conversations,
    writer,
    advance(ms: number) {
      now += ms
    },
    async complete(count = 1) {
      rig.show(
        Array.from({ length: count }, (_, index) => {
          const id = `m${index + 1}`
          return [
            rig.message(id),
            ...rig.turn(
              `item:t${index + 1}`,
              id,
              'completed',
              count === 1 ? 'Done' : `Answer ${index + 1}`
            )
          ]
        }).flat()
      )
      await rig.recovery.boot()
    },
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

it('requires Automation and disk access before recovering an interrupted connection', async () => {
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
  expect(h.turns).toEqual(['without permission'])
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
  h.add('during outage', 0)
  h.access.signedIn = true
  await h.manage('refresh')
  h.add('signed in again', 0)
  await h.poll()
  expect(h.turns).toEqual(['after sign-out', 'during outage', 'signed in again'])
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

it('continues reading with Messages closed and respects a manual pause', async () => {
  const h = await harness()
  h.access.automation = 'closed'
  h.access.signedIn = false
  h.add('still listening', 0)
  await h.poll()
  expect(h.turns).toEqual(['still listening'])
  await h.manage('pause')
  await h.manage('refresh')
  expect(h.state().status).toBe('paused')
  await h.manage('resume')
  expect(h.state().status).toBe('connected')
})

it.each([false, true])(
  'keeps an admitted turn, its answer and its conversation over pause, separate=%s',
  async (dedicated) => {
    const h = await harness(dedicated)
    h.add('first', 0)
    await h.poll()
    await h.manage('pause')
    await h.complete()
    await h.poll()
    expect(h.replies).toEqual([])
    await h.reboot()
    await h.manage('resume')
    await h.poll()
    h.add('follow up', 0)
    await h.poll()
    expect(h.turns).toEqual(['first', 'follow up'])
    expect(h.conversations).toHaveLength(1)
    expect(h.replies).toEqual([dedicated ? 'Done' : '[Scout] Done'])
  }
)

it('reports uncertain delivery durably and does not double send on resume', async () => {
  const h = await harness()
  h.add('question', 0)
  await h.poll()
  scripts.push('ORCA_SEND_STARTED')
  await h.complete()
  await h.poll()
  await h.reboot()
  expect(h.state()).toMatchObject({ status: 'paused', deliveryUnknown: true })
  await h.manage('resume')
  await h.poll()
  expect(h.replies).toEqual([])
})

it('recovers a scanned request and unread rows after an account preflight timeout', async () => {
  let fail = false
  const h = await harness(true, async () => {
    if (fail) {
      await messagesAccounts(false)
    }
  })
  await h.poll()
  h.add('in flight', 0)
  fail = true
  await expect(h.poll()).rejects.toThrow('IMESSAGE_CHECK_FAILED')
  h.add('during timeout', 0)
  fail = false
  await h.poll()
  await h.poll()
  expect(h.turns).toEqual(['in flight', 'during timeout'])
})

it('resumes after deletion and answers a new message with a reused row ID once', async () => {
  const h = await harness()
  h.add('deleted', 0)
  h.writer.exec("UPDATE message SET service='SMS' WHERE ROWID=2")
  await h.poll()
  h.writer.exec(
    'DELETE FROM chat_message_join WHERE message_id=2; DELETE FROM message WHERE ROWID=2'
  )
  await h.poll()
  h.add('new question', 0)
  await h.poll()
  await h.complete()
  await h.poll()
  await h.poll()
  expect(h.turns).toEqual(['new question'])
  expect(h.replies).toEqual(['[Scout] Done'])
})

it.each([
  ['(-1743)', 'permission', undefined],
  ['(1001)', 'paused', 'chat'],
  ['(1004)', 'paused', 'account'],
  ['(-600)', 'paused', 'not-ready']
])(
  'backs off and keeps the owed reply when a pre-send check fails with %s',
  async (error, status, problem) => {
    const h = await harness()
    h.add('question', 0)
    await h.poll()
    await h.complete()
    scripts.push(error, error, error)
    await h.poll()
    await h.poll()
    h.advance(2000)
    await h.poll()
    h.advance(2000)
    await h.poll()
    expect(h.state().status).toBe('connected')
    h.advance(2000)
    await h.poll()
    expect(h.state()).toMatchObject({ status, problem, deliveryUnknown: false })
    h.advance(60000)
    await h.poll()
    await h.poll()
    expect(h.replies).toEqual(['[Scout] Done'])
  }
)

it('recovers an owed answer after sign-out without any card action', async () => {
  const h = await harness()
  h.add('question', 0)
  await h.poll()
  await h.complete()
  h.access.signedIn = false
  await h.poll()
  expect(h.state().status).toBe('signed-out')
  h.advance(120000)
  await h.poll()
  expect(h.replies).toEqual([])
  h.access.signedIn = true
  h.advance(60000)
  await h.poll()
  await h.poll()
  expect(h.replies).toEqual(['[Scout] Done'])
})

it('answers every request once after a three-minute sign-out', async () => {
  const h = await harness(true)
  await h.poll()
  h.access.signedIn = false
  for (let i = 0; i < 3; i++) {
    h.add(`question ${i + 1}`, 0, start + i * 60000)
    await h.poll()
    h.advance(60000)
  }
  h.access.signedIn = true
  await h.poll()
  expect(h.turns).toEqual(['question 1', 'question 2', 'question 3'])
  await h.complete(3)
  for (let i = 0; i < 5; i++) {
    await h.poll()
    h.advance(2000)
  }
  expect(h.replies.sort()).toEqual(['Answer 1', 'Answer 2', 'Answer 3'])
})

it('expires old pending and unread requests after an hour while retaining the boundary', async () => {
  const h = await harness(true)
  await h.poll()
  h.access.signedIn = false
  h.add('pending', 0)
  await h.poll()
  h.add('expired', 0, start + 1000)
  h.add('fresh', 0, start + 2000)
  h.advance(3602000)
  h.access.signedIn = true
  await h.manage('open')
  expect(h.state().status).toBe('connected')
  await h.poll()
  expect(h.turns).toEqual(['fresh'])
})

it('rechecks a changed chat automatically and does not admit a different recipient', async () => {
  const h = await harness()
  await h.poll()
  h.writer.exec("UPDATE handle SET id='other@example.test' WHERE ROWID=1")
  await h.poll()
  expect(h.state()).toMatchObject({ status: 'paused', problem: 'chat' })
  h.writer.exec("UPDATE handle SET id='self@example.test' WHERE ROWID=1")
  h.add('restored', 0)
  h.advance(60000)
  await h.poll()
  expect(h.turns).toEqual(['restored'])
})

it('keeps the first connect cutoff when scanning the overlap a second time', async () => {
  const h = await harness()
  h.add('older', 0)
  h.add('recent', 0, start + 60000)
  h.advance(180000)
  await h.poll()
  await h.poll()
  expect(h.turns).toEqual(['recent'])
})
