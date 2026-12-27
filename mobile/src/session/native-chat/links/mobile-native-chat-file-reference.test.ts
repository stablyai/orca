import { describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'

const sessions = vi.hoisted(() => new Map<string, { launchDirectory?: string }>())
vi.mock('../agent-session/mobile-structured-session-status-feed', () => ({
  mobileStructuredSessionStatusFeed: () => ({ getSnapshot: () => sessions })
}))

const { mobileNativeChatFileReference } = await import('./mobile-native-chat-file-reference')

const source = { client: createFakeRpcClient(), sessionId: 's1' }
const reference = (worktreePath: string) =>
  mobileNativeChatFileReference('docs/paper.pdf', source, worktreePath)

describe('mobileNativeChatFileReference', () => {
  it('names the saved file for the agent, before and after the host reports its folder', () => {
    sessions.clear()
    expect(reference('/repo')).toBe('@/repo/docs/paper.pdf')
    expect(reference('C:\\repo')).toBe('@C:/repo/docs/paper.pdf')
    expect(reference('\\\\wsl.localhost\\Ubuntu\\repo')).toBe('@docs/paper.pdf')

    sessions.set('s1', {})
    // A terminal chat has no source, so its folder is never known.
    expect(mobileNativeChatFileReference('docs/paper.pdf', null, '/repo')).toBe(
      '@/repo/docs/paper.pdf'
    )
    expect(reference('/repo')).toBe('@docs/paper.pdf')

    sessions.set('s1', { launchDirectory: '/repo/packages/app' })
    expect(reference('/repo')).toBe('@../../docs/paper.pdf')
  })
})
