import { expect, vi } from 'vitest'
import {
  BotIMessageSetup,
  type IMessageManagement
} from '#shared/rpc-contract/bots-connector-setup-params'
import type { IMessageAccess } from '#shared/connector-imessage-contract'
import {
  admit,
  installReplyMatrix,
  start as openJournal
} from '../external-conversations/connector-reply-matrix.test-fixture'
import { sendSelfChat } from './messages-sender'
import { createIMessageSetup } from './imessage-setup'
import { probeMessages } from './imessage-probe'
import { messagesAccounts, openMessages } from './imessage-permissions'
import { fixture, start } from './self-chat.test-fixture'
import { disconnect } from './imessage-state'
import { workerCommands } from './imessage-worker'
import { createIMessageSession } from './imessage-session'

vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))
const checks = vi.hoisted((): string[] => [])
export const scripts: string[] = []
export const launches: string[][] = []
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
export async function harness(
  dedicated: boolean | 'phone' | 'email' = false,
  beforeCheck?: () => Promise<void>,
  receiving?: { aliases: unknown; claim?: string; account?: string }
) {
  const { reader, writer, add, restart } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  const botId = 'scout'
  const target = { ...reader.target, botId }
  const phone = dedicated === 'phone'
  const address = phone ? '+14155550123' : 'owner@example.test'
  if (receiving?.account) {
    writer.prepare('UPDATE chat SET account_login=?').run(receiving.account)
  }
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
  const hooks: {
    after?: (kind: string) => Promise<void>
    denyResume?: boolean
  } = {}
  let opened: Awaited<ReturnType<typeof call>> | undefined
  const setupFlow = createIMessageSetup({
    now: () => now,
    probe: async (command) => probeMessages(reader.path, command, now),
    accounts: async () => ({
      automation: 'allowed',
      aliases: receiving?.aliases,
      accounts: [{ id: target.accountId, address: target.address }]
    }),
    open: async (setup) => {
      expect(setup).toMatchObject(expected)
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
    const code = add(result.code, 0)
    if (receiving?.account) {
      writer.prepare('UPDATE message SET account=? WHERE ROWID=?').run(receiving.account, code)
    }
    if (receiving?.claim) {
      writer
        .prepare('UPDATE message SET destination_caller_id=? WHERE ROWID=?')
        .run(receiving.claim, code)
    }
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
          aliases: receiving?.aliases,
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
        replyTarget: () => null,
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
      call: async (command) => {
        if (command.kind === 'resume' && hooks.denyResume) {
          return { outcome: 'permission' }
        }
        const result = await call(command)
        await hooks.after?.(command.kind)
        return result
      },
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
    hooks,
    reader,
    async diagnostics() {
      const result = await manage('diagnostics')
      if (!result || !('json' in result)) {
        throw new Error('missing export')
      }
      return result.json
    },
    scriptOutput(...outputs: string[]) {
      checks.push(...outputs)
      useScriptedCheck = true
    },
    scriptAccounts(records: string[][]) {
      checks.push('{"permission":0}', JSON.stringify(records))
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
