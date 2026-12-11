import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'

const { openOwnedHttpLink } = vi.hoisted(() => ({ openOwnedHttpLink: vi.fn(() => 'orca-browser') }))

vi.mock('@/components/native-chat/links/actions/native-chat-http-link-source-owner', () => ({
  resolveNativeChatHttpLinkSourceOwner: () => ({ kind: 'ssh', connectionId: 'conn-1' })
}))
vi.mock('../workspace/workspace-browser-route-eligibility', () => ({
  canOpenRemoteLinkInWorkspaceBrowser: () => true
}))
vi.mock('../../workspace/creation/surface-policy/client-creation-action-policy', () => ({
  getWorkspaceClientCreationActionPolicy: () => ({ 'managed-browser': { state: 'enabled' } })
}))
vi.mock('./http-link-routing', () => ({ openOwnedHttpLink }))

const { openAppHttpLink, registerAppHttpLinkStateAccessor } = await import('./app-http-link-open')
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openAppHttpLink reads only activeWorktreeId; the owner and policy lookups are mocked.
registerAppHttpLinkStateAccessor(() => ({ activeWorktreeId: 'wt-1' }) as unknown as AppState)

describe('openAppHttpLink localSource', () => {
  it("keeps this computer's link off an SSH workspace browser", () => {
    openAppHttpLink('http://localhost:3000/', { localSource: true })
    expect(openOwnedHttpLink).toHaveBeenCalledWith(
      'http://localhost:3000/',
      expect.objectContaining({ worktreeId: null, sourceOwner: { kind: 'local' } })
    )
  })
})
