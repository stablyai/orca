import { predictionChannelSource } from '../../../native-chat/prompt-suggestions/prediction-channel-source'

export function predictionExtensionSource(omp: boolean): string {
  return (
    predictionChannelSource +
    String.raw`
function installPredictions(pi, dir) {
  if (!dir) return
  const omp = ${omp}
  let context, reply, ctx
  const channel = predictionChannel(dir, () => {
    context = reply = ctx = undefined
  })
  async function sample(source, instruction, signal, output) {
    function usage(m) {
      const u = m?.usage
      output.provider = m?.provider
      output.model = m?.model
      if (u)
        output.usage = {
          input: u.input,
          cacheRead: u.cacheRead,
          cacheWrite: u.cacheWrite,
          output: u.output,
          reasoningTokens: u.reasoningTokens,
          cost: u.cost?.total > 0 ? { total: u.cost.total } : undefined
        }
    }
    if (
      !ctx.isIdle() ||
      ctx.hasPendingMessages?.() ||
      ctx.sessionManager.getSessionId() !== source.session ||
      ctx.model?.provider !== source.provider ||
      ctx.model?.id !== source.model
    )
      return
    let m
    if (omp) {
      const turn = await ctx.runEphemeralTurn({
        promptText: instruction,
        minimizeEffort: true,
        purpose: 'composer-prediction',
        onUsage: usage,
        signal,
        replyMaxBytes: 2048
      })
      m = turn.assistantMessage
    } else {
      const messages = [
        ...context,
        reply,
        { role: 'user', content: [{ type: 'text', text: instruction }], timestamp: Date.now() }
      ]
      m = await ctx.modelRegistry
        .streamSimple(
          ctx.model,
          { messages },
          { sessionId: source.session, reasoning: ctx.thinkingLevel, signal }
        )
        .result()
    }
    usage(m)
    if (
      m.stopReason === 'stop' &&
      m.model === source.model &&
      m.provider === source.provider &&
      !m.content.some((c) => c.type === 'toolCall')
    ) {
      const text = m.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('')
        .trim()
      if (text.length <= 500) output.text = text
    }
  }
  pi.on('session_start', channel.start)
  pi.on('session_shutdown', channel.shutdown)
  for (const event of ['agent_start', 'model_select', 'session_compact'])
    pi.on(event, channel.clear)
  if (!omp) {
    pi.on('context_with_system', (e) => {
      context = e.messages
    })
    pi.on('message_end', (e) => {
      if (e.message.role === 'assistant') reply = e.message
    })
  }
  pi.on(omp ? 'agent_end' : 'agent_settled', (event, c) => {
    try {
      if (event.aborted || event.awaitingAsyncWork || event.willContinue) {
        channel.clear()
        return
      }
      if (omp) reply = event.messages.findLast((m) => m.role === 'assistant')
      if (
        reply?.stopReason !== 'stop' ||
        reply.provider !== c.model?.provider ||
        reply.model !== c.model?.id
      )
        return
      if (
        omp
          ? typeof c.runEphemeralTurn !== 'function'
          : !context || typeof c.modelRegistry.streamSimple !== 'function'
      )
        return
      const u = reply.usage
      ctx = c
      channel.offer(
        {
          session: c.sessionManager.getSessionId(),
          model: reply.model,
          provider: reply.provider,
          effort: omp ? pi.getThinkingLevel?.() : c.thinkingLevel,
          usage: u && { input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, output: u.output }
        },
        sample
      )
    } catch {
      channel.clear()
    }
  })
}
`
  )
}
