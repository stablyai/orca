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
import { createIMessageSetup } from './imessage-setup'
import { probeMessages } from './imessage-probe'
import { messagesAccounts } from './imessage-permissions'
import { fixture, start } from './self-chat.test-fixture'
import { disconnect } from './imessage-state'
import { workerCommands } from './imessage-worker'
import { createIMessageSession, openMessages } from './imessage-session'

vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))
const checks = vi.hoisted((): string[] => [])
const scripts = vi.hoisted((): string[] => [])
const launches = vi.hoisted((): string[][] => [])
vi.mock('@orca/process-host', () => ({
  runProcess: async ({
    program,
    args,
    input
  }: {
    program: string
    args: string[]
    input?: string
  }) => {
    if (program === '/usr/bin/osascript') {
      if (checks.length) {
        return { code: 0, timedOut: false, stdout: checks.shift(), stderr: '' }
      }
      if (input && !scripts.length) {
        return { code: 0, timedOut: false, stdout: '', stderr: '' }
      }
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
async function harness(
  dedicated: boolean | 'phone' | 'email' = false,
  beforeCheck?: () => Promise<void>
) {
  const { reader, writer, add, restart } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  const botId = 'scout'
  const target = { ...reader.target, botId }
  const phone = dedicated === 'phone'
  const address = phone ? '+14155550123' : 'owner@example.test'
  if (dedicated) {
    writer
      .prepare("UPDATE chat SET chat_identifier=?,guid='dedicated'")
      .run(phone ? 'tel:+14155550123' : dedicated === 'email' ? 'E:Owner@Example.test' : address)
    writer.prepare('UPDATE handle SET id=? WHERE ROWID=1').run(address)
    writer.exec("UPDATE handle SET id='+14155550124' WHERE ROWID=2")
  }
  const expected = dedicated
    ? {
        ...target,
        address,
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
        const refusal = await sendSelfChat(recipient, text)
        if (!refusal) {
          replies.push(text)
        }
        return refusal
      },
      () => now
    )
  let call = commands()
  let opened: Awaited<ReturnType<typeof call>> | undefined
  const setupFlow = createIMessageSetup({
    now: () => now,
    probe: async (command) => probeMessages(reader.path, command, now),
    accounts: async () => ({
      automation: 'allowed',
      accounts: [{ id: target.accountId, address: target.address }]
    }),
    open: async (setup) => {
      expect(setup).toEqual(expected)
      opened = await call({ kind: 'open', setup })
    }
  })
  const connect = { action: 'connect' as const, botId, login: target.address }
  async function connectThroughSetup() {
    expect(await setupFlow({ ...connect, login: 'other@example.test' })).toMatchObject({
      step: 'access'
    })
    if (!dedicated) {
      expect(await setupFlow(connect)).toEqual({ step: 'connected' })
      return
    }
    const result = await setupFlow({
      ...connect,
      owner: phone ? '+1 (415) 555-0123' : 'Owner@Example.test'
    })
    if (result.step !== 'claim') {
      throw new Error('missing claim')
    }
    const poll = { action: 'poll' as const, botId, token: result.token }
    const stranger = add(result.code, 0)
    writer.prepare('UPDATE message SET handle_id=2 WHERE ROWID=?').run(stranger)
    expect(await setupFlow(poll)).toEqual({ step: 'waiting' })
    expect((await call({ kind: 'open' })).binding).toBeUndefined()
    add(result.code, 0)
    expect(await setupFlow(poll)).toEqual({ step: 'connected' })
    expect(await setupFlow(poll)).toEqual({ step: 'expired' })
  }
  let useScriptedCheck = false

  async function load(first = false) {
    if (first) {
      await connectThroughSetup()
    }
    const { binding } = first && opened ? opened : await call({ kind: 'open' })
    if (!binding) {
      throw new Error('not connected')
    }
    return createIMessageSession(binding, {
      accounts: async (allow) => {
        await beforeCheck?.()
        if (useScriptedCheck) {
          useScriptedCheck = false
          return messagesAccounts(allow)
        }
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
    async diagnostics() {
      const result = await manage('diagnostics')
      if (!result || !('json' in result)) {
        throw new Error('missing export')
      }
      return result.json
    },
    scriptAccounts(records: string[][]) {
      checks.push('0', JSON.stringify(records))
      useScriptedCheck = true
    },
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
    async complete(count = 1, prose = 'Done') {
      rig.show(
        Array.from({ length: count }, (_, index) => {
          const id = `m${index + 1}`
          return [
            rig.message(id),
            ...rig.turn(
              `item:t${index + 1}`,
              id,
              'completed',
              count === 1 ? prose : `Answer ${index + 1}`
            )
          ]
        }).flat()
      )
      await rig.recovery.boot()
    },
    owed: () => rig.journal.readOwed(conversations[0], null, 50),
    reboot,
    poll: () => session.poll(),
    restore: () => call({ kind: 'open' })
  }
}

it.each(['phone', 'email'] as const)(
  'admits only the stored %s owner after reopening with a prefixed handle',
  async (kind) => {
    const h = await harness(kind)
    await h.reboot()
    h.writer
      .prepare('UPDATE handle SET id=? WHERE ROWID=1')
      .run(kind === 'phone' ? 'tel:+14155550123' : 'E:Owner@Example.test')
    const other = h.add('outsider', 0)
    h.writer.prepare('UPDATE message SET handle_id=2 WHERE ROWID=?').run(other)
    h.add('question', 0)
    await h.poll()
    expect(h.turns).toEqual(['question'])
    await h.complete()
    await h.poll()
    await h.poll()
    expect(h.replies).toEqual(['Done'])
  }
)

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
  h.advance(120000)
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

it.each([false, true])(
  'full connector lifecycle from verified setup through removal, separate=%s',
  async (dedicated) => {
    const h = await harness(dedicated)
    const prefix = dedicated ? '' : '[Scout] '
    h.add('too old at first scan', 0, start)
    h.add('first question', 0, start + 61000)
    h.advance(180000)
    await h.poll()
    expect(h.turns).toEqual(['first question'])
    await h.complete()
    await h.poll()
    h.add(`${prefix}Done`, 1, start + 180000)
    if (!dedicated) {
      h.add(`${prefix}Done`, 0, start + 180000)
    }
    await h.poll()
    await h.poll()
    expect(h.replies).toEqual([`${prefix}Done`])
    await h.manage('pause')
    h.add('while paused', 0, start + 180000)
    await h.poll()
    await h.manage('resume')
    h.access.signedIn = false
    h.add('expired', 0, start + 180000)
    await h.poll()
    expect(h.state().status).toBe('signed-out')
    h.add('recover me', 0, start + 181000)
    h.advance(3601000)
    h.access.signedIn = true
    await h.poll()
    expect(h.turns).toEqual(['first question', 'recover me'])
    await h.complete(2)
    await h.poll()
    await h.poll()
    expect(h.replies).toEqual([`${prefix}Done`, `${prefix}Answer 2`])
    h.writer.exec(
      'DELETE FROM chat_message_join WHERE message_id=(SELECT max(ROWID) FROM message); DELETE FROM message WHERE ROWID=(SELECT max(ROWID) FROM message)'
    )
    await h.poll()
    h.advance(3000)
    h.add('after deletion', 0, start + 3784000)
    await h.poll()
    await h.complete(3)
    await h.poll()
    await h.poll()
    expect(h.turns).toEqual(['first question', 'recover me', 'after deletion'])
    expect(h.replies).toEqual([`${prefix}Done`, `${prefix}Answer 2`, `${prefix}Answer 3`])
    expect(h.conversations).toHaveLength(1)
    const json = await h.diagnostics()
    expect(JSON.parse(json)).toMatchObject({
      mode: dedicated ? 'separate-account' : 'self-chat',
      state: 'connected',
      lastErrorKind: 'signed-out'
    })
    expect(json).not.toMatch(
      /@|first question|recover me|after deletion|Answer 2|example-account|MacBook/
    )
    await h.manage('remove')
    h.add('removed', 0, start + 3784000)
    await h.poll()
    expect(h.turns).toHaveLength(3)
    expect((await h.restore()).binding).toBeUndefined()
  }
)

it.each([
  ['(-1743)', 'permission'],
  ['(1001)', 'paused']
])(
  'holds the notice and increases the recheck delay until delivery after %s',
  async (error, status) => {
    const h = await harness()
    await h.poll()
    h.add('question', 0)
    await h.poll()
    await h.complete()
    h.access.automation = 'closed'
    for (const interval of [60000, 120000, 240000, 300000, 300000]) {
      scripts.push(error, error, error)
      await h.poll()
      if (interval !== 60000) {
        expect(h.state().status).toBe(status)
      }
      h.advance(2000)
      await h.poll()
      if (interval !== 60000) {
        expect(h.state().status).toBe(status)
      }
      h.advance(4000)
      await h.poll()
      expect(h.state().status).toBe(status)
      expect(JSON.parse(await h.diagnostics()).retry).toMatchObject({
        checkIntervalMs: interval,
        nextCheckInMs: interval,
        awaitingSend: true
      })
      h.advance(interval - 1)
      await h.poll()
      expect(h.replies).toEqual([])
      h.advance(1)
    }
    await h.poll()
    await h.poll()
    expect(h.replies).toEqual(['[Scout] Done'])
    expect(h.state().status).toBe('connected')
    expect(JSON.parse(await h.diagnostics()).retry.checkIntervalMs).toBe(60000)
  }
)

it.each([
  [['other', 'other@example.test'], 'account'],
  [['opaque', 'iMessage'], 'not-ready']
] as const)(
  'distinguishes an account mismatch from an unverified account during an idle check: %s',
  async (record, problem) => {
    const h = await harness()
    await h.poll()
    h.scriptAccounts([[...record]])
    h.advance(60000)
    await h.poll()
    expect(h.state()).toMatchObject({ status: 'paused', problem })
  }
)

it.each(['chat', 'database'])(
  'classifies a %s change between scan and send without exposing private data',
  async (reason) => {
    let change: (() => void) | undefined
    const h = await harness(false, async () => {
      change?.()
    })
    h.add('secret text +15550123456', 0)
    await h.poll()
    await h.complete()
    change = () =>
      h.writer.exec(
        reason === 'chat'
          ? "UPDATE chat SET chat_identifier='other@example.test'"
          : 'DELETE FROM message WHERE ROWID=2'
      )
    await h.poll()
    expect(h.replies).toEqual([])
    const json = await h.diagnostics()
    expect(JSON.parse(json)).toMatchObject({
      mode: 'self-chat',
      positions: { baseline: 1, cursor: 2, pending: 0 },
      lastErrorKind: reason,
      retry: { nextSendInMs: 2000, consecutiveSendFailures: 1 }
    })
    expect(json).not.toMatch(
      /@|secret text|15550123456|scout|example-account|MacBook|Done|iMessage;|chat.db/i
    )
  }
)

it('does not treat closing Messages as proof that Automation was granted', async () => {
  const h = await harness()
  h.access.automation = 'denied'
  await h.poll()
  h.access.automation = 'closed'
  h.advance(60000)
  await h.poll()
  expect(h.state().status).toBe('permission')
  h.access.automation = 'allowed'
  h.advance(120000)
  await h.poll()
  expect(h.state().status).toBe('connected')
})

it('delivers reply prose without transport controls before settling the journal', async () => {
  const h = await harness(true)
  h.add('question', 0)
  await h.poll()
  await h.complete(1, 'A\0B\u0007C\nD\tE')
  await h.poll()
  expect(h.replies).toEqual(['ABC\nD\tE'])
  expect(await h.owed()).toHaveLength(0)
})

it('keeps an unsendable reply owed and reports repeated failures', async () => {
  const h = await harness()
  h.add('question', 0)
  await h.poll()
  await h.complete(1, '\u0007\u001b')
  await h.poll()
  h.advance(2000)
  await h.poll()
  h.advance(4000)
  await h.poll()
  expect(h.replies).toEqual([])
  expect(await h.owed()).toHaveLength(1)
  expect(h.state()).toMatchObject({ status: 'paused', problem: 'not-ready' })
})
