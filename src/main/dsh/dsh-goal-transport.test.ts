import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import { DSH_GOAL_TRANSPORT } from './dsh-goal-transport'

// Exercise the ACP boundary with two agents on one stream. The harness owns the rounds.
it('keeps a goal request open across native rounds and controls without intercepting another session', async () => {
  const url = `data:text/javascript;base64,${Buffer.from(DSH_GOAL_TRANSPORT).toString('base64')}`
  const { goalStream } = await import(/* @vite-ignore */ url)
  const events = new EventEmitter()
  const agents = new Map(
    ['a', 'b'].map((id) => [
      id,
      {
        session: { id, header: {}, seq: 0 },
        status: 'idle',
        whenIdle: async () => {},
        inbox: { nextTurn: [] }
      }
    ])
  )
  const states = new Map()
  const services = {
    goals: { get: (agent: { session: { id: string } }) => states.get(agent.session.id) },
    commands: {
      find: () => ({
        definitionId: '@deepseek-ai/dsh-command-goal',
        description: 'Goal',
        input: { hint: 'objective' }
      }),
      execute: async (agent: { session: { id: string } }, text: string) => {
        if (text === '/goal count') {
          states.set(agent.session.id, {
            id: 'g',
            phase: 'active',
            activation: 'armed',
            roundsStarted: 0,
            maxGoalRounds: 8
          })
        }
        if (text === '/goal clear') {
          states.delete(agent.session.id)
        }
        return { result: { kind: 'success', text: states.get(agent.session.id)?.phase ?? 'empty' } }
      }
    }
  }
  const incoming = new TransformStream()
  const outgoing = new TransformStream()
  const wire = goalStream(
    {
      agents,
      on: events.on.bind(events),
      get: (key: keyof typeof services) => services[key],
      sessions: { flush: async () => {} }
    },
    { readable: incoming.readable, writable: outgoing.writable }
  )
  const sender = incoming.writable.getWriter()
  const native = wire.readable.getReader()
  const server = wire.writable.getWriter()
  const client = outgoing.readable.getReader()
  const receive = async () => (await client.read()).value
  const forward = async (message: unknown) => {
    const read = native.read()
    await sender.write(message)
    expect((await read).value).toEqual(message)
  }
  // Keep the provider's input flowing, as the ACP SDK would, even for intercepted messages.
  for (const id of ['a', 'b']) {
    await forward({ id, method: 'session/new', params: {} })
    const write = server.write({ id, result: { sessionId: id } })
    expect((await receive()).result._meta.orcaDshGoal.name).toBe('goal')
    await write
  }
  const pass = native.read()
  const prompt = (id: number, sessionId: string, text: string) => ({
    id,
    method: 'session/prompt',
    params: { sessionId, prompt: [{ type: 'text', text, _meta: { orcaDshGoal: true } }] }
  })
  await sender.write(prompt(1, 'a', '/goal count'))
  expect((await receive()).params.sessionId).toBe('a')
  await sender.write(prompt(2, 'b', '/goal'))
  expect((await receive()).params.update.content.text.trim()).toBe('empty')
  expect((await receive()).id).toBe(2)
  await sender.write(prompt(3, 'a', '/goal count'))
  expect((await receive()).error).toBeDefined()
  const ordinary = {
    id: 4,
    method: 'session/prompt',
    params: { sessionId: 'b', prompt: [{ type: 'text', text: 'hello' }] }
  }
  await sender.write(ordinary)
  expect((await pass).value).toEqual(ordinary)
  const goal = states.get('a')
  for (const round of [1, 2]) {
    goal.roundsStarted = round
    events.emit('session/event', agents.get('a')!.session, {
      type: 'user/message',
      data: { source: { kind: 'goal', round } }
    })
    expect((await receive()).params.update.content.text.trim()).toBe(`Goal round ${round}`)
  }
  Object.assign(goal, { phase: 'complete', activation: 'disarmed' })
  events.emit('goal/activation-changed', { sessionId: 'a' })
  expect((await receive()).params.update.content.text.trim()).toBe(
    'Goal complete (disarmed). Rounds: 2/8'
  )
  expect(await receive()).toMatchObject({ id: 1, result: { stopReason: 'end_turn' } })
  const endOfInput = native.read()
  await sender.write(prompt(5, 'a', '/goal clear'))
  expect((await receive()).params.update.content.text.trim()).toBe('empty')
  expect(await receive()).toMatchObject({ id: 5, result: { stopReason: 'end_turn' } })
  expect(states.has('a')).toBe(false)
  await sender.close()
  expect((await endOfInput).done).toBe(true)
})
