import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { BOUNDED_FRAME_CONTENT_BUDGET_BYTES } from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import { queuedImageHistoryReader } from './structured-agent-session-queued-image-capability'

describe('queuedImageHistoryReader', () => {
  it('returns undefined for desktop/runtime readers that support queued image cards', () => {
    expect(queuedImageHistoryReader({ clientKind: undefined })).toBeUndefined()
    expect(
      queuedImageHistoryReader({
        clientKind: 'runtime',
        clientCapabilities: [AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY]
      })
    ).toBeUndefined()
  })

  it('uses BOUNDED_FRAME_READER and optional own-agent scope for mobile readers', () => {
    const mobile = queuedImageHistoryReader(
      {
        clientKind: 'mobile',
        clientCapabilities: [AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY]
      },
      true
    )
    expect(mobile?.wireForm).toBe('bounded')
    expect(mobile?.budgetBytes).toBe(BOUNDED_FRAME_CONTENT_BUDGET_BYTES)
    expect(mobile?.scope).toBe('own-agent')
    expect(mobile?.snapshot).toBeUndefined()

    const legacyMobile = queuedImageHistoryReader(
      {
        clientKind: 'mobile',
        clientCapabilities: []
      },
      false
    )
    expect(legacyMobile?.wireForm).toBe('bounded')
    expect(legacyMobile?.budgetBytes).toBe(BOUNDED_FRAME_CONTENT_BUDGET_BYTES)
    expect(legacyMobile?.scope).toBeUndefined()
    expect(legacyMobile?.snapshot).toBeTypeOf('function')
  })
})
