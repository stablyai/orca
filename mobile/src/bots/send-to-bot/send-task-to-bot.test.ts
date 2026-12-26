import { describe, expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { BotTask } from '../../../../src/shared/bots/bot-task-handoff'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { ActionableTaskItem } from '../../tasks/mobile-tasks-project-workspace-types'
import type { PhoneBot } from '../core/host-bots-operations'
import { projectRowSendTarget, taskItemSendTarget } from './send-task-target'
import { createTaskSend } from './send-task-to-bot'
import { anyBotCanTakeTask } from './task-bot-hosts'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))

const task: BotTask = {
  provider: 'github',
  url: 'https://github.example.com/acme/web/issues/4',
  number: 4
}
const triage = {
  id: 'b1',
  name: 'Triage',
  folder: 'triage',
  folderWorkspaceId: 'fw-1',
  avatar: null,
  paused: false,
  agent: 'claude',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null
}

let hosts = 0

/** A computer answering at the wire, so the real list, start and send run against it. */
function computer(answers: {
  bots?: unknown[]
  start?: () => Promise<RpcResponse>
  send?: () => Promise<RpcResponse>
}) {
  const sent: { method: string; params: unknown }[] = []
  const client = createFakeRpcClient()
  client.sendRequest = async (method, params) => {
    sent.push({ method, params })
    switch (method) {
      case 'status.get':
        return rpcSuccess('1', { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] })
      case 'bots.list':
        return rpcSuccess('1', {
          bots: answers.bots ?? [triage],
          botsEnabled: true,
          hideBotCreatedWorkspaces: false
        })
      case 'bots.session.start':
        return answers.start?.() ?? rpcSuccess('1', { sessionId: 'chat-1' })
      case 'agentSession.send':
        return (
          answers.send?.() ??
          rpcSuccess('1', {
            ok: true,
            value: { clientMessageId: 'm1', submission: { dispatchState: 'accepted' } }
          })
        )
      default:
        throw new Error(`unexpected ${method}`)
    }
  }
  hosts += 1
  return {
    host: { hostId: 'local' as const, hostKey: `desk-${hosts}\nlocal`, client },
    calls: (method: string) =>
      sent.filter((entry) => entry.method === method).map((entry) => entry.params)
  }
}

describe('sending a task to a bot from the phone', () => {
  it('sends the link and note to a new chat, once for two taps', async () => {
    const { host, calls } = computer({})
    const send = createTaskSend()
    const [first, second] = await Promise.all([
      send(host, triage, task, ' Find it '),
      send(host, triage, task, ' Find it ')
    ])
    expect(first).toMatchObject({ ok: true, sessionId: 'chat-1', bot: { id: 'b1' } })
    expect(second).toBeNull()
    expect(calls('bots.session.start')).toEqual([{ botId: 'b1' }])
    expect(calls('agentSession.send')).toEqual([
      expect.objectContaining({
        envelope: expect.objectContaining({ sessionId: 'chat-1', expectedRuntimeFence: null }),
        body: expect.objectContaining({
          blocks: [
            { type: 'text', text: 'https://github.example.com/acme/web/issues/4\n\nFind it' }
          ]
        })
      })
    ])
  })

  it('starts nothing for a bot deleted or paused since it was picked', async () => {
    for (const bots of [[], [{ ...triage, paused: true }]]) {
      const { host, calls } = computer({ bots })
      expect(await createTaskSend()(host, triage, task, '')).toEqual({
        ok: false,
        failure: "Triage can't take this now. Pick another bot."
      })
      expect(calls('bots.session.start')).toEqual([])
    }
  })

  it('starts nothing for a link that carries credentials', async () => {
    const { host, calls } = computer({})
    const url = 'https://user:token@github.example.com/acme/web/issues/4'
    expect(await createTaskSend()(host, triage, { ...task, url }, '')).toMatchObject({ ok: false })
    expect(calls('bots.session.start')).toEqual([])
  })

  it('reports a failed start and a refused message, and can send again after', async () => {
    let starts = 0
    let sends = 0
    const refused: RpcResponse = {
      id: '1',
      ok: false,
      error: { code: 'invalid_argument', message: 'no' }
    }
    const { host } = computer({
      start: async () => (++starts === 1 ? refused : rpcSuccess('1', { sessionId: 'chat-1' })),
      send: async () =>
        ++sends === 1
          ? refused
          : rpcSuccess('1', {
              ok: true,
              value: { clientMessageId: 'm1', submission: { dispatchState: 'accepted' } }
            })
    })
    const send = createTaskSend()
    expect(await send(host, triage, task, '')).toEqual({
      ok: false,
      failure: 'Couldn’t start the chat'
    })
    expect(await send(host, triage, task, '')).toEqual({
      ok: false,
      failure: "Couldn't send this to Triage. Try again."
    })
    expect(await send(host, triage, task, '')).toMatchObject({ ok: true })
  })

  it('opens the chat for an unconfirmed message, so a retry never sends the task twice', async () => {
    const { host } = computer({
      send: async () => rpcSuccess('1', { ok: true, value: { clientMessageId: 'm1' } })
    })
    expect(await createTaskSend()(host, triage, task, '')).toMatchObject({
      ok: true,
      sessionId: 'chat-1'
    })
  })
})

describe('offering Send to bot', () => {
  it('needs an unpaused bot on a computer that answers', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `paused` is read.
    const bots = (...paused: boolean[]) => paused.map((value) => ({ paused: value })) as PhoneBot[]
    expect(anyBotCanTakeTask([])).toBe(false)
    expect(anyBotCanTakeTask([{ online: true, bots: bots(true) }])).toBe(false)
    expect(anyBotCanTakeTask([{ online: false, bots: bots(false) }])).toBe(false)
    expect(
      anyBotCanTakeTask([
        { online: false, bots: bots(false) },
        { online: true, bots: bots(true, false) }
      ])
    ).toBe(true)
  })
})

describe('the task a start control sends', () => {
  it('keeps what tells one task from another on every tracker', () => {
    const item = (provider: string, source: object) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the target reads only these fields of a task.
      taskItemSendTarget({ provider, source: { title: 'T', ...source } } as ActionableTaskItem).task
    expect([
      item('gitlab', {
        type: 'mr',
        url: 'https://gl.example.com/a/-/merge_requests/45',
        number: 45
      }),
      item('linear', { id: 'uuid', url: 'https://l.example.com/ENG-412', identifier: 'ENG-412' }),
      item('jira', { id: '10001', url: 'https://j.example.com/browse/PROJ-412', key: 'PROJ-412' })
    ]).toEqual([
      {
        provider: 'gitlab',
        kind: 'mr',
        url: 'https://gl.example.com/a/-/merge_requests/45',
        number: 45
      },
      { provider: 'linear', url: 'https://l.example.com/ENG-412', identifier: 'ENG-412' },
      { provider: 'jira', url: 'https://j.example.com/browse/PROJ-412', identifier: 'PROJ-412' }
    ])
  })

  it('has nothing to send for a project draft', () => {
    const content = {
      number: null,
      title: 'Draft',
      body: null,
      url: null,
      state: null,
      isDraft: null,
      repository: null,
      labels: [],
      assignees: []
    }
    expect(projectRowSendTarget({ content })).toBeNull()
  })
})
