import { it, expect } from 'vitest'
import type { AiVaultListArgs } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { indexedAiVaultHostReader } from '../../../shared/ai-vault/sync/session-index'
import {
  historySession,
  listResult
} from '../structured-sessions/structured-session-ownership.test-support'
import { conditionalAiVaultListResult } from './session-list-fingerprint'

it('recovers the authoritative row when a delta changes its contents under the same session ID', async () => {
  const reader = indexedAiVaultHostReader()
  const same = historySession({ id: 'same', totalTokens: 11 })
  const edited = historySession({ id: 'edited', totalTokens: 20 })
  const first = {
    ...listResult(),
    sessions: [same, edited],
    sessionIndex: {
      project: { hostId: 'host', projectId: 'project' },
      hostIndex: 1,
      projectIndex: 1,
      fingerprint: 'initial'
    }
  }
  await reader('host', {}, async () => conditionalAiVaultListResult(first, null))
  const next = {
    ...first,
    sessionIndex: { ...first.sessionIndex, hostIndex: 2, projectIndex: 2, fingerprint: 'second' },
    sessions: [{ ...edited, totalTokens: 41 }, same]
  }
  const host = (args: AiVaultListArgs) =>
    conditionalAiVaultListResult(next, args.afterFingerprint, args.force, args.sessionIndex)
  const recovered = await reader('host', {}, async (args) => {
    const reply = host(args)
    if (args.force) {
      return reply
    }
    expect(reply.sessionDelta?.order).toEqual([-1, 0])
    return { ...reply, sessions: [{ ...edited, totalTokens: 999 }] }
  })
  expect(recovered.sessions.map(({ id, totalTokens }) => [id, totalTokens])).toEqual([
    ['edited', 41],
    ['same', 11]
  ])
})
