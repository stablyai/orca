import { predictionChannelSource } from '../../../native-chat/prompt-suggestions/prediction-channel-source'

export function predictionExtensionSource(omp: boolean): string {
  return (
    predictionChannelSource +
    String.raw`
import { isDeepStrictEqual } from 'node:util'

// Pi moves the last cache marker to the new user message and may unwrap a single text block.
function predictionMessages(messages) {
  const prefix = messages.slice(0, -2)
  const instruction = messages.at(-1)?.content
  const marker = Array.isArray(instruction) && instruction.at(-1)?.cache_control
  const last = prefix.at(-1)
  if (marker?.type !== 'ephemeral' || (last?.role !== 'user' && last?.role !== 'system')) return prefix
  const content = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content
  const block = Array.isArray(content) && content.at(-1)
  if (block && !block.cache_control) {
    prefix[prefix.length - 1] = {
      ...last,
      content: [...content.slice(0, -1), { ...block, cache_control: marker }]
    }
  }
  return prefix
}

// Pi runs context_with_system handlers in sequence. Only the encoded request reflects later edits.
function predictionPrefix(payload, sampling = false) {
  const field = ['messages', 'input', 'contents'].find((k) => Array.isArray(payload?.[k]))
  if (!field || payload.previous_response_id || payload[field].length <= (sampling ? 2 : 0)) return
  return {
    field,
    messages: sampling ? predictionMessages(payload[field]) : payload[field],
    system: payload.system ?? payload.instructions ?? payload.config?.systemInstruction,
    tools: payload.tools ?? payload.toolConfig ?? payload.config?.tools
  }
}

function installPredictions(pi, dir) {
  if (!dir) return
  const omp = ${omp}
  let context, prefix, reply, ctx
  const channel = predictionChannel(dir, () => {
    context = prefix = reply = ctx = undefined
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
      const original = prefix
      let verified = false
      m = await ctx.modelRegistry
        .streamSimple(ctx.model, { messages }, {
          sessionId: source.session,
          reasoning: ctx.thinkingLevel,
          signal,
          onPayload(payload) {
            verified = !!original && isDeepStrictEqual(original, predictionPrefix(payload, true))
            if (!verified || signal.aborted) throw new Error('Prediction prefix changed')
          }
        })
        .result()
      if (!verified) return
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
      prefix = undefined
    })
    pi.on('before_provider_request', (e) => {
      if (context) prefix = predictionPrefix(e.payload)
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
          : !context || !prefix || typeof c.modelRegistry.streamSimple !== 'function'
      )
        return
      const u = reply.usage
      ctx = c
      channel.offer(
        {
          session: c.sessionManager.getSessionId(),
          model: reply.model,
          provider: reply.provider,
          effort: omp ? undefined : c.thinkingLevel,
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
