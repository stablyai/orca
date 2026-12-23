import { expect, it } from 'vitest'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { startCodexTurn } from './codex-structured-turn-start'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { structuredMessageSteeringOptionsDiffer } from '../../../../shared/agent-session/options/codex-message-compiler'

const body = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hello' }]
} satisfies Parameters<typeof startCodexTurn>[1]['body']

it('requires Blue on the exact model and current connection, even for a resumed choice', async () => {
  const options = new Map([
    ['model', 'mainline'],
    ['cyberAccessProgram', 'daybreakBlue']
  ])
  let programs: unknown = ['standard', 'daybreakBlue']
  const sent: unknown[] = []
  const host: CodexTurnHost = {
    threadId: 'thread',
    options,
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: {
      async request(method, params) {
        if (method === 'model/list') {
          return params?.cursor
            ? { data: [{ id: 'mainline', availableAccessPrograms: { cyber: programs } }] }
            : {
                data: [{ id: 'other', availableAccessPrograms: { cyber: ['daybreakBlue'] } }],
                nextCursor: 'second'
              }
        }
        if (method !== 'turn/start') {
          throw new Error(method)
        }
        sent.push([params?.model, params?.cyberAccessProgram])
        return {}
      }
    }
  }
  const send = (clientMessageId: string) => startCodexTurn(host, { body, clientMessageId })
  await send('first')
  options.delete('model')
  await send('second')
  programs = ['standard']
  await expect(send('revoked')).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
  programs = ['standard', 'daybreakRed']
  await expect(send('different-program')).rejects.toBeInstanceOf(
    StructuredAgentSessionInputNotAdmitted
  )
  programs = 'daybreakBlue'
  await expect(send('malformed')).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
  options.set('model', 'mainline')
  options.set('cyberAccessProgram', 'standard')
  await send('off')
  options.delete('cyberAccessProgram')
  await send('unset')
  expect(sent).toEqual([
    ['mainline', 'daybreakBlue'],
    ['mainline', 'daybreakBlue'],
    ['mainline', 'standard'],
    ['mainline', 'standard']
  ])
})

it('does not steer a message across a change in access program', () => {
  expect(
    structuredMessageSteeringOptionsDiffer(
      {
        kind: 'codex',
        compiler: { active: {}, activeInput: { cyberAccessProgram: 'daybreakBlue' }, defaults: {} }
      },
      {}
    )
  ).toBe(true)
  expect(
    structuredMessageSteeringOptionsDiffer(
      {
        kind: 'codex',
        compiler: { active: {}, activeInput: {}, defaults: {} }
      },
      { cyberAccessProgram: 'daybreakBlue' }
    )
  ).toBe(true)
})

it('refuses Blue if a standard turn opens while the model listing is in flight', async () => {
  const running = new Set<string>()
  const host: CodexTurnHost = {
    threadId: 'thread',
    options: new Map([
      ['model', 'mainline'],
      ['cyberAccessProgram', 'daybreakBlue']
    ]),
    activeTurnIds: running,
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: {
      async request(method) {
        if (method === 'model/list') {
          running.add('standard')
          return {
            data: [{ id: 'mainline', availableAccessPrograms: { cyber: ['daybreakBlue'] } }]
          }
        }
        throw new Error(`Unexpected dispatch: ${method}`)
      }
    }
  }
  await expect(startCodexTurn(host, { body, clientMessageId: 'blue' })).rejects.toBeInstanceOf(
    StructuredAgentSessionInputNotAdmitted
  )
})

it.each(['reattach', 'timeout'])(
  'refuses steering without the running program after %s',
  async (scenario) => {
    const running = new Set(['reattached'])
    const host: CodexTurnHost = {
      threadId: 'thread',
      options: new Map([['model', 'mainline']]),
      activeTurnIds: running,
      appliedTurnInputOptions: { cyberAccessProgram: 'daybreakBlue' },
      dispatchEchoes: createCodexDispatchEchoes(),
      turnOpenWaits: createCodexTurnOpenWaits(),
      connection: {
        async request(method) {
          if (method === 'model/list') {
            return {
              data: [{ id: 'mainline', availableAccessPrograms: { cyber: ['daybreakBlue'] } }]
            }
          }
          if (method === 'turn/start') {
            running.add('unconfirmed')
            throw new Error('transport timeout')
          }
          throw new Error('unexpected steer')
        }
      }
    }
    const blue = { model: 'mainline', cyberAccessProgram: 'daybreakBlue' }
    if (scenario === 'reattach') {
      await expect(
        startCodexTurn(host, {
          body,
          clientMessageId: 'again',
          turnOptions: blue,
          liveTurnId: 'reattached'
        })
      ).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
      return
    }
    running.clear()
    await expect(
      startCodexTurn(host, { body, clientMessageId: 'blue', turnOptions: blue })
    ).rejects.toThrow('transport timeout')
    await expect(
      startCodexTurn(host, {
        body,
        clientMessageId: 'plain',
        turnOptions: {},
        liveTurnId: 'unconfirmed'
      })
    ).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
  }
)
