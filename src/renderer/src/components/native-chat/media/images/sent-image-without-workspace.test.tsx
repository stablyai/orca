// @vitest-environment happy-dom
import { resolveObjectURL } from 'node:buffer'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { resetLocalImageCacheState } from '@/components/editor/document-images/local-image-src-cache'
import { offerTeamSharing } from '@/runtime/hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { NativeChatTabTranscriptScope } from '../../native-chat-transcript-scope'
import { NativeChatImageAttachments } from './NativeChatImageAttachments'
import { useNativeChatImageRuntimeContext } from './native-chat-image-runtime-context'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcCall>()),
  callRuntimeRpc: vi.fn()
}))

const SHARED = 'shared-bot-share-1'
const UPLOAD = '0b9f7a52-1c5e-4d0a-9a43-5f1f6f0c2d11'
const STORE = `/o/orca/agent-session-attachments/${UPLOAD}`
const STORED = `${STORE}/orca-paste-1765500000000-${UPLOAD}.png`
const readLocalFile = vi.fn()
let sharing: Awaited<ReturnType<typeof offerTeamSharing>> | null = null
let target: RuntimeClientTarget = { kind: 'environment', environmentId: SHARED }

const homeRow = (id: string, environmentId: string) => ({
  ...makeFolderWorkspace({ id, name: 'Ivy', projectGroupId: 'bots', folderPath: '/o/ivy' }),
  executionHostId: `runtime:${environmentId}` as const
})

/** The Home's chat tab, saved under `workspace` and run by `environmentId`. */
function seedHomeTab(workspace: string, environmentId: string): void {
  target = { kind: 'environment', environmentId }
  const tab: Tab = {
    id: 'home-tab',
    entityId: 's1',
    groupId: 'g',
    worktreeId: workspace,
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'Home',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    executionHostId: `runtime:${environmentId}`
  }
  useAppStore.setState({ unifiedTabsByWorktree: { [workspace]: [tab] } })
}

beforeEach(async () => {
  sharing = await offerTeamSharing({
    sharing: true,
    hosts: [
      {
        environmentId: SHARED,
        shareId: 'share-1',
        botId: 'ivy',
        botName: 'Ivy',
        ownerName: 'Jo',
        link: 'live',
        holds: false,
        held: []
      }
    ]
  })
  vi.stubGlobal('IntersectionObserver', undefined)
  // happy-dom cannot fetch blob URLs. Read the actual fixture bytes from Node's URL registry.
  vi.stubGlobal('fetch', async (url: string) => {
    const blob = resolveObjectURL(url)
    return { ok: Boolean(blob), blob: async () => blob }
  })
  vi.stubGlobal('api', { fs: { readFile: readLocalFile } })
  vi.mocked(callRuntimeRpc).mockResolvedValue({
    content:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    isBinary: true,
    isImage: true,
    mimeType: 'image/png'
  })
  useAppStore.setState(useAppStore.getInitialState(), true)
  // The Home's row is listed under its scoped id; its open chat tab was saved under the raw one.
  seedHomeTab('folder:f1', SHARED)
  useAppStore.setState({ folderWorkspaces: [homeRow('shared~share-1~f1', SHARED)] })
})

afterEach(() => {
  cleanup()
  resetLocalImageCacheState()
  replaceRuntimeEnvironmentRevisions([])
  sharing?.stop()
  sharing = null
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

type ImageBlock = Extract<NativeChatBlock, { type: 'image-ref' }>

function SentImages({ images }: { images: ImageBlock[] }): React.JSX.Element {
  const runtimeContext = useNativeChatImageRuntimeContext('home-tab')
  return (
    <NativeChatTabTranscriptScope tabId="home-tab" sessionId="s1" target={target} isVisible>
      <NativeChatImageAttachments blocks={images} runtimeContext={runtimeContext} />
    </NativeChatTabTranscriptScope>
  )
}

const stored = (path: string): ImageBlock => ({ type: 'image-ref', path })
const hostReads = () =>
  vi
    .mocked(callRuntimeRpc)
    .mock.calls.filter(([, method]) => method === 'agentSessionAttachment.read')

it.each([
  ['outside the chat store', stored('/o/ivy/shot.png')],
  ['climbing out of the store', stored('/o/agent-session-attachments/../../shot.png')],
  ['loose in the store', stored('/o/agent-session-attachments/shot.png')],
  ['as a file URL with a store-shaped query', stored(`file:///home/u/a.png?${STORE}/a.png`)],
  ['as a file URL with a store-shaped fragment', stored(`file:///home/u/a.png#${STORE}/a.png`)],
  ['relative, with a store-shaped query', stored(`../a.png?${STORE}/a.png`)],
  [
    'beside a URL that is read instead',
    { ...stored(`${STORE}/b.png`), url: 'file:///home/u/a.png' }
  ]
])('reads nothing, here or there, for an image %s', async (_name, image) => {
  // A stored image after it in the same message has been read once its tile shows.
  render(<SentImages images={[image, stored(STORED)]} />)
  await screen.findByRole('button', { name: 'View image: Pasted image' })
  expect(hostReads().map(([, , params]) => params)).toEqual([{ path: STORED }])
  expect(readLocalFile).not.toHaveBeenCalled()
  expect(screen.getAllByRole('button', { name: /^View image/ })).toHaveLength(1)
})

it.each([
  ['with # ? and % in its name', `${STORE}/a #1? 100%.png`, `${STORE}/a #1? 100%.png`],
  [
    'on a Windows host',
    `C:\\Users\\u\\orca\\agent-session-attachments\\${UPLOAD}\\a.png`,
    expect.stringMatching(new RegExp(`agent-session-attachments.${UPLOAD}.a\\.png$`))
  ]
])('reads a stored image %s from the host', async (_name, path, expected) => {
  render(<SentImages images={[stored(path)]} />)
  await waitFor(() => expect(hostReads()).toHaveLength(1))
  expect(hostReads()[0][2]).toEqual({ path: expected })
  expect(readLocalFile).not.toHaveBeenCalled()
})
