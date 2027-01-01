import { predictionChannelSource } from '../../native-chat/prompt-suggestions/prediction-channel-source'

export function openCodePredictionSource() {
  return (
    predictionChannelSource +
    String.raw`
export default {
  id: 'orca-acp-prediction',
  async setup(ctx) {
    const dir = process.env.ORCA_CHAT_PREDICTION_DIR
    if (!dir || typeof ctx.session?.generate !== 'function') return async () => {}
    const channel = predictionChannel(dir, () => {})
    const controller = new AbortController()
    const hooks = []
    let last, sampling
    channel.start()
    async function sample(source, prompt, signal, output) {
      const sessionID = source.session
      const session = await ctx.session.get({ sessionID }, { signal })
      if (
        session.id !== sessionID ||
        session.parentID ||
        session.outcome !== 'succeeded' ||
        (session.model &&
          (session.model.providerID !== source.provider || session.model.id !== source.model)) ||
        signal.aborted
      )
        return
      const request = { source }
      sampling = request
      let r
      try {
        r = await ctx.session.generate({ sessionID, prompt }, { signal })
      } finally {
        if (sampling === request) sampling = undefined
      }
      output.provider = request.actual?.providerID
      output.model = request.actual?.id
      const u = r.tokens
      output.usage = {
        input: u.input,
        cacheRead: u.cache.read,
        cacheWrite: u.cache.write,
        output: u.output + u.reasoning,
        reasoningTokens: u.reasoning,
        cost: r.cost > 0 ? { total: r.cost } : undefined
      }
      if (r.text.length <= 500) output.text = r.text
    }
    const dispose = async () => {
      controller.abort()
      channel.shutdown()
      for (const hook of hooks) await hook.dispose()
    }
    try {
      hooks.push(
        await ctx.session.hook('model.request', (event) => {
          if (event.kind !== 'primary') return
          channel.clear()
          last = {
            session: event.sessionID,
            model: event.model.id,
            provider: event.model.providerID
          }
        })
      )
      hooks.push(
        await ctx.session.hook('generate', (event) => {
          if (sampling && event.sessionID === sampling.source.session) {
            const { model, provider } = sampling.source
            if (event.model.id !== model || event.model.providerID !== provider)
              throw new Error('Prediction model changed')
            sampling.actual = event.model
          }
        })
      )
      void (async () => {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          if (event.type === 'credential.switched' || event.type === 'credential.updated') {
            last = undefined
            channel.clear()
          }
          if (!last || event.data?.sessionID !== last.session) continue
          if (
            [
              'session.model.selected',
              'session.agent.selected',
              'session.compaction.started',
              'session.inbox.enqueued'
            ].includes(event.type)
          ) {
            last = undefined
            channel.clear()
            continue
          }
          if (event.type === 'session.step.ended' && event.data.finish === 'stop') {
            const u = event.data.tokens
            last.usage = {
              input: u.input,
              cacheRead: u.cache.read,
              cacheWrite: u.cache.write,
              output: u.output + u.reasoning
            }
          }
          if (event.type === 'session.execution.succeeded' && last.usage)
            channel.offer(last, sample)
        }
      })().catch(() => channel.shutdown())
    } catch {
      await dispose()
    }
    return dispose
  }
}
`
  )
}
