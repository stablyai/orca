// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { resetLocalImageCacheState } from '@/components/editor/document-images/local-image-src-cache'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import type { WslHostStatus } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useNativeChatMentionFiles } from '../../composer/pickers/use-native-chat-mention-files'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatImageAttachments } from './NativeChatImageAttachments'
import { NativeChatTabTranscriptScope } from '../../native-chat-transcript-scope'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcCall>()),
  callRuntimeRpc: vi.fn()
}))

const OLD_PATH = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo'
const OLD_KEY = `repo-1::${OLD_PATH}`
const HOST_KEY = 'repo-1::/home/dev/repo'
const HOST = 'wsl-ubuntu'
const readLocalFile = vi.fn()

const setHost = (state: WslHostStatus['state']): void =>
  useAppStore.setState({
    wslHostStatuses: { [HOST]: { environmentId: HOST, distro: 'Ubuntu', state, detail: null } }
  })

const hostRow: Worktree = {
  id: HOST_KEY,
  repoId: 'repo-1',
  path: '/home/dev/repo',
  hostId: `runtime:${HOST}`,
  runtimeOwnerEnvironmentId: HOST,
  head: 'abc',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true,
  displayName: 'repo',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.stubGlobal('api', { fs: { readFile: readLocalFile } })
  vi.mocked(callRuntimeRpc).mockRejectedValue(new Error('no such file'))
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    runtimeEnvironments: [
      {
        ...runtimeEnvironment(HOST, 'rt-1', 1),
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
      }
    ],
    wslMovedProjects: [
      {
        kind: 'repo',
        id: 'repo-1',
        displayName: 'repo',
        path: OLD_PATH,
        distro: 'Ubuntu',
        localChatIds: ['s1']
      }
    ],
    worktreesByRepo: { 'repo-1': [hostRow] },
    unifiedTabsByWorktree: {
      [OLD_KEY]: [
        {
          id: 'chat-tab',
          entityId: 's1',
          groupId: 'g',
          worktreeId: OLD_KEY,
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          label: 'Claude Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          executionHostId: 'local'
        }
      ]
    }
  })
})

afterEach(() => {
  cleanup()
  resetLocalImageCacheState()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it("offers Start for a moved chat's image, then reads it from the host", async () => {
  setHost('distro-stopped')
  render(
    <NativeChatTabTranscriptScope
      tabId="chat-tab"
      sessionId="s1"
      target={{ kind: 'local' }}
      isVisible
    >
      <NativeChatMarkdown content="![Shot](docs/shot.png)" />
    </NativeChatTabTranscriptScope>
  )
  expect(screen.getByRole('button', { name: 'Start Ubuntu to load: Shot' })).toBeTruthy()
  expect(callRuntimeRpc).not.toHaveBeenCalled()
  act(() => setHost('ready'))
  await waitFor(() =>
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: HOST },
      expect.stringMatching(/^files\./),
      expect.objectContaining({ worktree: `id:${HOST_KEY}`, relativePath: 'docs/shot.png' }),
      expect.anything()
    )
  )
  expect(readLocalFile).not.toHaveBeenCalled()
})

it('lists the files on the host for @ in a moved chat, once its distro runs', async () => {
  setHost('distro-stopped')
  const { result } = renderHook(() =>
    useNativeChatMentionFiles({
      query: '',
      terminalTabId: 'chat-tab',
      structuredWorktreeId: OLD_KEY
    })
  )
  expect(result.current.hostHold?.distro).toBe('Ubuntu')
  expect(callRuntimeRpc).not.toHaveBeenCalled()
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method, params) => {
    expect(params).toMatchObject({ worktree: `id:${HOST_KEY}` })
    return method === 'files.listAll'
      ? ['src/a.ts']
      : { files: [], totalCount: 0, truncated: false, quickOpenSearchVersion: 3 }
  })
  act(() => setHost('ready'))
  await waitFor(() => expect(result.current.files).toContain('src/a.ts'))
})

it('reads an image sent in a moved chat from this computer, and one its agent viewed from the host', async () => {
  setHost('ready')
  const sent = 'C:/Orca/agent-session-attachments/2f0e6a0c-6a0b-4a55-9b37-0f1f6d0c1a11/sent.png'
  render(
    <NativeChatTabTranscriptScope
      tabId="chat-tab"
      sessionId="s1"
      target={{ kind: 'local' }}
      isVisible
    >
      <NativeChatImageAttachments
        runtimeContext={null}
        blocks={[
          { type: 'image-ref', path: sent },
          { type: 'image-ref', path: `${OLD_PATH}\\docs\\viewed.png` }
        ]}
      />
    </NativeChatTabTranscriptScope>
  )
  await waitFor(() =>
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: HOST },
      expect.stringMatching(/^files\./),
      expect.objectContaining({ relativePath: 'docs/viewed.png' }),
      expect.anything()
    )
  )
  await waitFor(() => expect(readLocalFile).toHaveBeenCalledOnce())
  expect(readLocalFile.mock.calls[0]?.[0]).toMatchObject({ filePath: sent })
})
