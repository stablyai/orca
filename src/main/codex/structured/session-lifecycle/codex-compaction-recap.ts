import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { codexCompactionRecapPrompt } from '#shared/native-chat/transcript/notices/codex-compaction-recap'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { codexForkModelOverrides } from '../../codex-fork-model-overrides'
import {
  codexReadOnlyMcpOff,
  codexReadOnlyThreadConfig
} from '../prompts/codex-structured-read-only'
import {
  runCodexProviderAppServer,
  type CodexProviderInvocationDeps
} from './codex-provider-session-rename'

type Recap = NonNullable<StructuredAgentSessionAdapter['recapCompaction']>

// Ephemeral threads have no readable history. Take only the final answer from the matching turn.
export function codexRecapAnswer(
  turn: Record<string, unknown>,
  turnId: string,
  streamed?: ReadonlyMap<string, string>
): string {
  if (turn.id !== turnId || turn.status !== 'completed' || !Array.isArray(turn.items)) {
    throw new Error('Codex did not complete the recap')
  }
  const messages = turn.items
    .map(readRecord)
    .filter((item) => item.type === 'agentMessage' && item.phase !== 'commentary')
  const text =
    turn.items.length === 0
      ? streamed?.get(turnId)?.trim()
      : messages
          .map((item) => readString(item, 'text'))
          .filter(Boolean)
          .join('\n\n')
          .trim()
  if (!text) {
    throw new Error('Codex returned an empty recap')
  }
  return text.length > 32_768 ? ellipsizeCodeUnits(text, 32_767) : text
}

export function createCodexCompactionRecap(
  invocationFor: () => CodexProviderInvocationDeps | undefined
): Recap {
  return async (record, locale, signal, checkSource) => {
    const invocation = invocationFor()
    const source = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
    if (!invocation || source?.transport !== 'codex-app-server' || source.agent !== 'codex') {
      throw new Error('Codex thread unavailable')
    }
    const completion = Promise.withResolvers<Record<string, unknown>>()
    let forkId: string | null = null
    let expectedTurn: string | null = null
    const streamed = new Map<string, string>()
    const onNotificationFrame = (frame: unknown) => {
      const event = readRecord(frame)
      const params = readRecord(event.params)
      if (!forkId || params.threadId !== forkId) {
        return
      }
      if (event.method === 'item/completed') {
        // Older app-servers finish with an empty turn.items.
        const item = readRecord(params.item)
        const id = readString(params, 'turnId')
        const text = readString(item, 'text')?.trim()
        if (
          id &&
          (!expectedTurn || id === expectedTurn) &&
          item.type === 'agentMessage' &&
          item.phase !== 'commentary' &&
          text
        ) {
          const previous = streamed.get(id)
          if (previous || streamed.size < 4) {
            streamed.set(id, [previous, text].filter(Boolean).join('\n\n').slice(0, 32_769))
          }
        }
      } else if (event.method === 'turn/completed') {
        const turn = readRecord(params.turn)
        if (!expectedTurn || turn.id === expectedTurn) {
          completion.resolve(turn)
        }
      }
    }
    return runCodexProviderAppServer(
      record,
      {
        ...invocation,
        resolveLaunchArgs: () => record.launchArgs ?? invocation.resolveLaunchArgs()
      },
      { signal, timeoutMs: 90_000, experimentalApi: true, onNotificationFrame },
      async (rpc, cwd) => {
        const threadId = source.nativeId
        const metadata = readRecord(
          readRecord(await rpc.request('thread/read', { threadId, includeTurns: false })).thread
        )
        if (metadata.id !== threadId) {
          throw new Error('Missing source thread')
        }
        const config = {
          ...codexReadOnlyThreadConfig('reply-only'),
          ...(await codexReadOnlyMcpOff(rpc, cwd)),
          'agents.enabled': false,
          'features.multi_agent_v2': false
        }
        await checkSource()
        signal.throwIfAborted()
        rpc.signal?.throwIfAborted()
        const result = readRecord(
          await rpc.request('thread/fork', {
            threadId,
            cwd,
            ephemeral: true,
            excludeTurns: true,
            sandbox: 'read-only',
            approvalPolicy: 'never',
            config,
            ...codexForkModelOverrides(record.options?.model, metadata)
          })
        )
        const fork = readRecord(result.thread)
        forkId = readString(fork, 'id')
        if (!forkId || forkId === threadId || fork.ephemeral !== true) {
          throw new Error('Codex did not create a temporary copy')
        }
        await checkSource()
        signal.throwIfAborted()
        rpc.signal?.throwIfAborted()
        const started = readRecord(
          await rpc.request('turn/start', {
            threadId: forkId,
            input: [{ type: 'text', text: codexCompactionRecapPrompt(locale), text_elements: [] }],
            ...(record.options?.effort ? { effort: record.options.effort } : {})
          })
        )
        const turnId = readString(readRecord(started.turn), 'id')
        if (!turnId) {
          throw new Error('Missing recap turn')
        }
        expectedTurn = turnId
        const turn = await waitForPromiseWithSignal(completion.promise, rpc.signal ?? signal)
        return codexRecapAnswer(turn, turnId, streamed)
      }
    )
  }
}
