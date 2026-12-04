import { describe, expect, it } from 'vitest'
import { classifyChatProviderError } from './chat-provider-error-class'
import { describeStop } from './worker-turn-stop-wording'
import type { WorkerTurnStop } from './worker-turn-stop-report'

const SENTENCE = "Codex couldn't finish this response. Open Details for more information."
const GATEWAY =
  'unexpected status 502 Bad Gateway: Previous response owner account is unavailable; retry later., url: http://gateway.example:2455/backend-api/codex/responses'
const DROPPED =
  'stream disconnected before completion: Upstream websocket closed before response.completed'
const CHAT = 'orca_session_id:11111111-2222-4333-8444-555555555555'

describe('naming a provider transport failure', () => {
  it('names only a typed response failure, from the provider’s own detail', () => {
    const failed = (detail?: string, kind = 'providerResponseFailed') => ({ detail, kind })
    expect(classifyChatProviderError(failed(GATEWAY))).toBe('provider_gateway_owner_unavailable')
    expect(classifyChatProviderError(failed(DROPPED))).toBe('provider_stream_disconnected')
    expect(classifyChatProviderError(failed())).toBeNull()
    expect(classifyChatProviderError(failed('  '))).toBeNull()
    expect(classifyChatProviderError(failed('model overloaded'))).toBeNull()
    // Another failure that quotes the words, or a row from a host without typed failures.
    expect(classifyChatProviderError(failed(DROPPED, 'providerExited'))).toBeNull()
    expect(classifyChatProviderError({ detail: DROPPED })).toBeNull()
  })

  it('gives one next step, which reads the partial work before retrying', () => {
    const stop = (detail: string, from = CHAT) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: describeStop reads only from and requestError on this path.
      ({
        from,
        reason: 'errored',
        requestError: {
          text: SENTENCE,
          detail,
          kind: 'providerResponseFailed',
          providerError: classifyChatProviderError({ kind: 'providerResponseFailed', detail })
        }
      }) as unknown as WorkerTurnStop
    const context = { task: 'task_t', taskId: 'task_t', dispatchId: 'ctx_terra' }
    const read =
      "the turn already did with your Orca CLI's `orchestration worker-read --dispatch ctx_terra`"
    const send =
      'send only what is left with `orchestration send --to dispatch:ctx_terra --subject "Retry" --body "..."`.'
    const gateway = describeStop(stop(GATEWAY), context)
    expect(gateway).toContain(`Details from the agent: ${GATEWAY}`)
    expect(gateway.split('\n').at(-1)).toBe(
      `Provider error: provider_gateway_owner_unavailable. The gateway can't reach the account that owns this conversation's last response. Read what ${read}; later, ${send}`
    )
    const dropped = describeStop(stop(DROPPED), context)
    expect(dropped.split('\n').at(-1)).toBe(
      `Provider error: provider_stream_disconnected. The provider's stream closed before the response finished. To retry, read what ${read}, then ${send}`
    )
    // A terminal worker gets the same one step, not a second next step or output line.
    const terminal = describeStop(stop(DROPPED, 'term_worker'), context)
    expect(terminal.match(/worker-read/g)).toHaveLength(1)
    expect(terminal.split('\n').at(-1)).toContain('Provider error: provider_stream_disconnected.')
    // No claim of retries the provider's words never showed.
    expect(dropped).not.toContain('retries')
    // A stop with no named provider error keeps the ordinary wording, whatever its detail says.
    const unnamed = describeStop(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      {
        from: CHAT,
        reason: 'errored',
        requestError: { text: SENTENCE, detail: DROPPED, kind: 'providerResponseFailed' }
      } as unknown as WorkerTurnStop,
      context
    )
    expect(unnamed).not.toContain('Provider error:')
  })

  it('prints no empty Details line for a blank detail', () => {
    const text = describeStop(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      {
        from: CHAT,
        reason: 'errored',
        requestError: { text: SENTENCE, detail: '  ', kind: 'providerResponseFailed' }
      } as unknown as WorkerTurnStop,
      { task: 'task_t', taskId: 'task_t', dispatchId: 'ctx_terra' }
    )
    expect(text).not.toContain('Details from the agent')
    expect(text).toContain(`Error: ${SENTENCE}`)
  })

  it('redacts a credential the provider echoed in its words', () => {
    const leaked = `${DROPPED} url: https://user:hunter2@gateway.example/v1`
    const text = describeStop(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      {
        from: 'orca_session_id:11111111-2222-4333-8444-555555555555',
        reason: 'errored',
        requestError: { text: SENTENCE, detail: leaked }
      } as unknown as WorkerTurnStop,
      { task: 'task_t', taskId: 'task_t', dispatchId: 'ctx_terra' }
    )
    expect(text).not.toContain('hunter2')
  })
})
