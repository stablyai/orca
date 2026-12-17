// DSH ACP only projects committed messages. Forward numbers from the native stream, never content.
export const DSH_OUTPUT_PLUGIN = String.raw`
  const active = new WeakMap()
  const wide = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
  function send(session, update) {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', method: '_orca/output', params: { sessionId: session.id, update }
    }) + '\n')
  }
  ctx.on('session/event', (session, { type, data, seq }) => {
    if (type === 'turn/start') {
      active.set(session, { turn: data.turn, step: 0, output: 0, seq })
      send(session, { kind: 'start', turn: data.turn })
      return
    }
    const state = active.get(session)
    if (!state || state.turn !== data?.turn || seq <= state.seq) return
    state.seq = seq
    if (type === 'step/start') {
      if (data.step !== state.step + 1 || state.pending) state.invalid = true
      state.step = data.step
      state.pending = true
    } else if (type === 'assistant/message') {
      const tokens = data.usage?.outputTokens
      if (!state.pending || data.step !== state.step || !Number.isSafeInteger(tokens) || tokens <= 0 || data.interrupted) state.invalid = true
      else state.output += tokens
      state.pending = false
    } else if (type === 'assistant/attempt') {
      state.invalid = true
    } else if (type === 'turn/end') {
      active.delete(session)
      const valid = data.reason?.kind === 'completed' && !state.invalid && !state.pending
      send(session, { kind: 'end', turn: state.turn, output: valid ? state.output : 0 })
    }
  })
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const session = agent.session
    const state = active.get(session)
    if (!state) return
    if (frame.type === 'start' && state.turn === frame.turn) {
      state.attempt = frame.attemptId
      state.last = 0
      state.count = 0
      state.index = -1
    } else if (state.attempt === frame.attemptId) {
      if (frame.type === 'end') {
        state.attempt = undefined
        if (state.last) send(session, { kind: 'clear', turn: state.turn })
      } else if (frame.type === 'chunk' && frame.index > state.index && frame.chunk.type === 'text-delta') {
        state.index = frame.index
        for (const char of frame.chunk.text) {
          state.count += wide.test(char) ? 1 : 0.25
        }
        if (frame.time - state.last >= 250) {
          send(session, { kind: 'sample', turn: state.turn, count: state.count, at: frame.time })
          state.last = frame.time
        }
      }
    }
  }, { global: true })
`
