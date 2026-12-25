import { expect, it } from 'vitest'
import { withLocalWslMovedChatIds } from './wsl-moved-local-chat-ids'

// STA-34834 (#79387) scanned moved projects for every saved chat at startup.
it('reads repo ids once for indexing and once for the matched output row', async () => {
  let reads = 0
  const projects = Array.from({ length: 100 }, (_, index) => ({
    kind: 'repo' as const,
    get id() {
      reads++
      return String(index)
    },
    displayName: 'repo',
    path: 'C:/repo',
    distro: 'Ubuntu'
  }))
  const saved = Array.from({ length: 2000 }, (_, index) => ({
    sessionId: String(index),
    location: { executionHostId: 'local' as const, workspaceId: '99::C:/repo' }
  }))
  const result = await withLocalWslMovedChatIds(projects, async () => saved)
  expect(reads).toBe(101)
  expect(result[99].localChatIds).toHaveLength(2000)
})
