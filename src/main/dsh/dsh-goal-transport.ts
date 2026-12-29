// Executed in the installed DSH runtime, using its own SDK for stdio framing.
export const DSH_GOAL_TRANSPORT = String.raw`
import { createRequire } from 'node:module'
import { Readable, Writable } from 'node:stream'
import { pathToFileURL } from 'node:url'

export const inject = ['agents', 'sessions']
export async function apply(ctx) {
  let createStream
  try {
    const acp = createRequire(process.argv[1]).resolve('@deepseek-ai/dsh-acp')
    const sdk = await import(
      pathToFileURL(createRequire(acp).resolve('@agentclientprotocol/sdk')).href
    )
    createStream = () =>
      goalStream(
        ctx,
        sdk.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))
      )
  } catch (error) {
    ctx.logger.warn('Orca goal transport unavailable: ' + error.message)
  }
  let stream
  ctx.on(
    'internal/config',
    (fiber, next) => {
      const config = next()
      const entry = fiber.entry
      if (
        !createStream ||
        entry?.options.id !== 'acp' ||
        entry.options.name !== '@deepseek-ai/dsh-acp' ||
        fiber.parent.fiber?.entry === entry ||
        config.stream
      )
        return config
      return { ...config, stream: (stream ??= createStream()) }
    },
    { prepend: true, global: true }
  )
  ctx.provide('orcaDshGoals', {})
}

export function goalStream(ctx, transport) {
  const writer = transport.writable.getWriter()
  const pending = new Map()
  const sessions = new Map()
  const write = (message) => writer.write(message)
  const reply = (id, result) => write({ jsonrpc: '2.0', id, result })
  const fail = (id, error) =>
    write({ jsonrpc: '2.0', id, error: { code: -32603, message: String(error.message ?? error) } })
  const report = (sessionId, text) =>
    write({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: text + '\n\n' }
        }
      }
    })
  const goals = () => ctx.get('goals', false)
  const commands = () => ctx.get('commands', false)
  const active = (goal) => goal?.phase === 'active' && goal.activation === 'armed'
  const current = (entry) => goals().get(entry.agent)
  const pause = (entry) => {
    const goal = current(entry)
    if (active(goal) && entry.run?.goalId === goal.id)
      goals().pause(entry.agent, { id: goal.id, revision: goal.revision })
  }
  function stop(entry) {
    if (!entry?.run) return
    entry.run.cancelled = true
    pause(entry)
    entry.run.wake()
  }
  ctx.on('goal/activation-changed', ({ sessionId }) => sessions.get(sessionId)?.run?.wake())
  ctx.on('agent/error', ({ agent, error }) => {
    const run = sessions.get(agent.session.id)?.run
    if (run) {
      run.error = error
      run.wake()
    }
  })
  ctx.on('session/event', (session, event) => {
    const run = sessions.get(session.id)?.run
    if (!run) return
    if (event.type === 'user/message' && event.data.source?.kind === 'goal') {
      const { round } = event.data.source
      if (round > 0) void report(session.id, 'Goal round ' + round).catch(run.wake)
    }
  })
  async function command(message, text, side) {
    const { sessionId } = message.params
    const entry = sessions.get(sessionId)
    if (
      !entry ||
      ctx.agents.get(sessionId) !== entry.agent ||
      typeof text !== 'string' ||
      !/^\/goal(?:\s|$)/u.test(text)
    )
      throw Error('Unavailable DSH goal command')
    const control = /^\/goal(?:\s+(?:clear|pause|edit(?:\s+[\s\S]+)?))?$/iu.test(text.trim())
    const editing = /^\/goal\s+edit\s+/iu.test(text)
    if (
      (side || entry.run || entry.agent.status !== 'idle') &&
      (!control || (editing && current(entry)?.phase === 'complete'))
    )
      throw Error('Pause or stop the running turn before starting another goal')
    if (entry.command) throw Error('Another goal command is being applied')
    entry.command = true
    const mayStart = !control || (editing && current(entry)?.phase === 'complete')
    const run = !side && mayStart && !entry.run ? { wake: () => {}, cancelled: false } : null
    if (run) entry.run = run
    try {
      let output
      try {
        // A pre-step cancellation can restore an unadmitted goal message to DSH's inbox.
        // Its old revision would block the official driver's fresh reservation on resume.
        if (!side && /^\/goal\s+resume$/iu.test(text.trim())) {
          const previous = current(entry)
          for (const message of entry.agent.inbox.nextTurn) {
            const source = message.source
            if (
              previous &&
              source?.kind === 'goal' &&
              source.goalId === previous.id &&
              source.revision < previous.revision
            ) {
              entry.agent.inbox.remove(message.id)
            }
          }
        }
        const execution = await commands().execute(
          entry.agent,
          text,
          [],
          new AbortController().signal
        )
        if (!execution || execution.result.kind !== 'success')
          throw Error(execution?.result.text ?? 'Unavailable DSH goal command')
        if (run) {
          run.goalId = current(entry)?.id
          if (run.cancelled) pause(entry)
        } else if (entry.run && /^\/goal\s+clear$/iu.test(text.trim())) {
          entry.agent.cancel({ kind: 'user' })
        }
        output = execution.result.text
      } finally {
        entry.command = false
      }
      await report(sessionId, output)
      await ctx.sessions.flush(entry.agent.session)
      if (run) {
        while (
          !run.cancelled &&
          !run.error &&
          active(current(entry)) &&
          current(entry).id === run.goalId
        ) {
          const changed = Promise.withResolvers()
          run.wake = changed.resolve
          const timer = setTimeout(changed.resolve, 60000)
          const seq = entry.agent.session.seq
          await changed.promise.finally(() => clearTimeout(timer))
          if (
            !run.cancelled &&
            active(current(entry)) &&
            entry.agent.status === 'idle' &&
            entry.agent.session.seq === seq
          ) {
            pause(entry)
            throw Error('DSH goal driver made no progress while idle. Goal paused.')
          }
        }
        await entry.agent.whenIdle()
        await ctx.sessions.flush(entry.agent.session)
        if (run.error) throw run.error
        const goal = current(entry)
        if (goal)
          await report(
            sessionId,
            'Goal ' +
              goal.phase +
              ' (' +
              goal.activation +
              '). Rounds: ' +
              goal.roundsStarted +
              '/' +
              goal.maxGoalRounds +
              (goal.blockedReason ? '. ' + goal.blockedReason.message : '')
          )
      }
      await reply(message.id, { stopReason: run?.cancelled ? 'cancelled' : 'end_turn' })
    } finally {
      if (run && entry.run === run) {
        try {
          pause(entry)
        } finally {
          entry.run = null
        }
      }
    }
  }
  function observeOpen(message, request) {
    const id = message.result?.sessionId ?? request.sessionId
    const agent = id && ctx.agents.get(id)
    const descriptor = agent && commands()?.find(agent, 'goal')
    if (
      !agent ||
      agent.session.header.origin === 'subagent' ||
      !goals() ||
      descriptor?.definitionId !== '@deepseek-ai/dsh-command-goal'
    )
      return message
    sessions.set(id, { agent, run: null, command: false })
    const command = {
      name: 'goal',
      description: descriptor.description,
      input: { hint: descriptor.input.hint }
    }
    return {
      ...message,
      result: { ...message.result, _meta: { ...message.result._meta, orcaDshGoal: command } }
    }
  }
  return {
    readable: transport.readable.pipeThrough(
      new TransformStream({
        transform(message, controller) {
          const { method, params, id } = message
          const sessionId = params?.sessionId
          const entry = sessions.get(sessionId)
          const block = params?.prompt?.length === 1 && params.prompt[0]
          const side = method === '_orca/dsh_goal_control'
          if (side || (method === 'session/prompt' && block?._meta?.orcaDshGoal === true)) {
            void command(message, side ? params.text : block.text, side)
              .catch((error) => fail(id, error))
              .catch(() => {})
            return
          }
          if (method === 'session/prompt' && entry?.run) {
            void fail(id, Error('A goal is running in this session')).catch(() => {})
            return
          }
          if (method === 'session/new' || method === 'session/resume')
            pending.set(id, { sessionId })
          if (method === 'session/cancel' || method === 'session/close') stop(entry)
          if (method === 'session/close') sessions.delete(sessionId)
          controller.enqueue(message)
        },
        flush() {
          for (const entry of sessions.values()) stop(entry)
        }
      })
    ),
    writable: new WritableStream({
      write(message) {
        if (!message.method && pending.has(message.id)) {
          const request = pending.get(message.id)
          pending.delete(message.id)
          if (message.result) message = observeOpen(message, request)
        }
        return write(message)
      }
    })
  }
}
`
