import { describe, expect, it } from 'vitest'
import { classifyChatProviderError } from './chat-provider-error-class'
import { describeStop } from './worker-turn-stop-wording'
import type { WorkerTurnStop } from './worker-turn-stop-report'

const SENTENCE = "Codex couldn't finish this response. Open Details for more information."
const GATEWAY =
  'unexpected status 502 Bad Gateway: Previous response owner account is unavailable; retry later., url: http://gateway.example:2455/backend-api/codex/responses'
const DROPPED =
  'stream disconnected before completion: Upstream websocket closed before response.completed'

describe('naming a provider transport failure', () => {
  it('reads the gateway owner refusal and the dropped stream from the saved detail', () => {
    expect(classifyChatProviderError({ text: SENTENCE, detail: GATEWAY })).toBe(
      'provider_gateway_owner_unavailable'
    )
    expect(classifyChatProviderError({ text: SENTENCE, detail: DROPPED })).toBe(
      'provider_stream_disconnected'
    )
    expect(classifyChatProviderError({ text: SENTENCE })).toBeNull()
    expect(classifyChatProviderError({ text: SENTENCE, detail: 'model overloaded' })).toBeNull()
  })

  it('tells the coordinator the conversation is unchanged and how to retry', () => {
    const stop = (detail: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: describeStop reads only from and requestError on this path.
      ({
        from: 'orca_session_id:11111111-2222-4333-8444-555555555555',
        reason: 'errored',
        requestError: { text: SENTENCE, detail, kind: 'providerResponseFailed' }
      }) as unknown as WorkerTurnStop
    const context = { task: 'task_t', taskId: 'task_t', dispatchId: 'ctx_terra' }
    const gateway = describeStop(stop(GATEWAY), context)
    expect(gateway).toContain(`Details from the agent: ${GATEWAY}`)
    expect(gateway).toContain('Provider error: provider_gateway_owner_unavailable.')
    expect(gateway).toContain(
      'Provider error: provider_gateway_owner_unavailable. The gateway can\'t reach the account that owns this conversation\'s last response. Retry later with your Orca CLI\'s `orchestration send --to dispatch:ctx_terra --subject "Retry" --body "..."`.'
    )
    const dropped = describeStop(stop(DROPPED), context)
    expect(dropped).toContain(
      'Provider error: provider_stream_disconnected. The provider\'s stream closed before the response finished, after the agent\'s own retries. Retry with your Orca CLI\'s `orchestration send --to dispatch:ctx_terra --subject "Retry" --body "..."`.'
    )
    expect(dropped).not.toContain('provider_gateway_owner_unavailable')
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
