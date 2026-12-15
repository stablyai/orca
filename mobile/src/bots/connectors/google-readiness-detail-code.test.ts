import { describe, expect, it } from 'vitest'
import { googleStatusRead } from '../../session/native-chat/transcript/bot-cards/mobile-bot-card-operations'

function readServices(service: Record<string, unknown>) {
  const status = googleStatusRead.interpret({
    id: 'rpc-1',
    ok: true,
    result: { accounts: [{ email: 'me@example.test', services: [service] }] },
    _meta: { runtimeId: 'r1' }
  })
  return status.accounts?.[0]?.services[0]
}

describe('the phone Google status reader', () => {
  it('keeps a readiness detailCode beside the English detail', () => {
    expect(
      readServices({
        service: 'gmail',
        state: 'error',
        detail: "Couldn't reach Google.",
        detailCode: 'googleReadinessUnreachable'
      })
    ).toMatchObject({ detail: "Couldn't reach Google.", detailCode: 'googleReadinessUnreachable' })
  })

  it('keeps the service and its English when an older host sends no code or a newer one a bad shape', () => {
    const malformed = readServices({
      service: 'gmail',
      state: 'error',
      detail: "Couldn't reach Google.",
      detailCode: 7
    })
    expect(malformed).toMatchObject({ state: 'error', detail: "Couldn't reach Google." })
    expect(malformed?.detailCode).toBeUndefined()
  })
})
