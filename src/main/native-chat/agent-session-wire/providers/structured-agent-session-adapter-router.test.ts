import { expect, it } from 'vitest'
import { StructuredAgentSessionAdapterRouter } from './structured-agent-session-adapter-router'
import { claudeAndCodexDeclared } from './testing/structured-agent-session-adapter-router.test-fixture'

it('refuses destructive rewind in a read-only group member chat even if its agent can rewind', () => {
  const router = new StructuredAgentSessionAdapterRouter(claudeAndCodexDeclared(), async () => {})

  expect(router.rewindSupport('ordinary', 'codex').supported).toBe(true)
  expect(router.rewindSupport('bot-group-member-sage', 'codex')).toEqual({
    supported: false,
    reason: 'unsupported'
  })
})
