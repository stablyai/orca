// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { resetLocalImageCacheState } from '@/components/editor/document-images/local-image-src-cache'
import { offerTeamSharing } from '@/runtime/hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import { focusOpenSessionInTwinRow } from '@/lib/agent-session/open/twin-row-session-focus'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { NativeChatTabTranscriptScope } from '../../native-chat-transcript-scope'
import { NativeChatImageGallery } from './gallery/NativeChatImageGallery'
import { NativeChatGalleryMessageContext } from './gallery/native-chat-image-gallery-context'
import { NativeChatImageAttachments } from './NativeChatImageAttachments'
import { useNativeChatImageRuntimeContext } from './native-chat-image-runtime-context'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcCall>()),
  callRuntimeRpc: vi.fn()
}))

const SHARED = 'shared-bot-share-1'
const PAIRED = 'paired-1'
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
  vi.stubGlobal('api', { fs: { readFile: readLocalFile } })
  vi.mocked(callRuntimeRpc).mockResolvedValue({
    content: 'iVBORw0KGgo=',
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
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

it("reads a sent image from the chat's own host when its tab's workspace has no row", async () => {
  expect(focusOpenSessionInTwinRow('folder:shared~share-1~f1', 's1')).toBe(true)
  expect(useAppStore.getState().activeWorktreeId).toBe('folder:f1')
  render(<SentImages images={[stored(STORED)]} />)
  await waitFor(() =>
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      target,
      'agentSessionAttachment.read',
      { path: STORED },
      expect.anything()
    )
  )
  expect(await screen.findByRole('button', { name: 'View image: Pasted image' })).toBeTruthy()
  expect(readLocalFile).not.toHaveBeenCalled()
})

it.each([
  ['outside the chat store', stored('/o/ivy/shot.png')],
  ['climbing out of the store', stored('/o/agent-session-attachments/../../shot.png')],
  ['loose in the store', stored('/o/agent-session-attachments/shot.png')],
  ['as a file URL with a store-shaped query', stored(`file:///home/u/a.png?${STORE}/a.png`)],
  ['as a file URL with a store-shaped fragment', stored(`file:///home/u/a.png#${STORE}/a.png`)],
  ['relative, with a store-shaped query', stored(`../a.png?${STORE}/a.png`)],
  ['beside a URL that is read instead', { ...stored(STORED), url: 'file:///home/u/a.png' }]
])('reads nothing, here or there, for an image %s', async (_name, image) => {
  render(<SentImages images={[image]} />)
  await settle()
  expect(callRuntimeRpc).not.toHaveBeenCalled()
  expect(readLocalFile).not.toHaveBeenCalled()
  expect(screen.queryByRole('button')).toBeNull()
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

it.each([false, true])(
  'grants only the stored image in a message beside an ordinary one (gallery: %s)',
  async (inGallery) => {
    const images = [stored(STORED), stored('/o/ivy/shot.png')]
    render(
      inGallery ? (
        <NativeChatImageGallery loadedMessageIds={new Set(['m1'])}>
          <div data-native-chat-gallery-root="">
            <NativeChatGalleryMessageContext value="m1">
              <SentImages images={images} />
            </NativeChatGalleryMessageContext>
          </div>
        </NativeChatImageGallery>
      ) : (
        <SentImages images={images} />
      )
    )
    const tile = await screen.findByRole('button', { name: 'View image: Pasted image' })
    const read = tile.querySelector('img')?.getAttribute('src')
    expect(read).toMatch(/^blob:/)
    fireEvent.click(tile)
    // The viewer loads the same stored image (its picture draws once the browser lays it out).
    expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe(read)
    expect(screen.getByText('shot.png')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'View image: shot.png' })).toBeNull()
    await settle()
    expect(hostReads().map(([, , params]) => params)).toEqual([{ path: STORED }])
    expect(readLocalFile).not.toHaveBeenCalled()
  }
)

it.each([
  ['a paired server', PAIRED],
  ["a shared agent's host", SHARED]
])('keeps the image and its tile when the workspace row arrives late, on %s', async (_, env) => {
  if (env === PAIRED) {
    replaceRuntimeEnvironmentRevisions([{ id: PAIRED, createdAt: 1, pairingRevision: 7 }])
    useAppStore.setState({ runtimeEnvironments: [runtimeEnvironment(PAIRED, 'runtime-1', 7)] })
  }
  const workspace = env === PAIRED ? 'f2' : 'shared~share-1~f2'
  seedHomeTab(`folder:${workspace}`, env)
  render(<SentImages images={[stored(STORED)]} />)
  const tile = await screen.findByRole('button', { name: 'View image: Pasted image' })
  useAppStore.setState({
    folderWorkspaces: [...useAppStore.getState().folderWorkspaces, homeRow(workspace, env)]
  })
  await settle()
  expect(screen.getByRole('button', { name: 'View image: Pasted image' })).toBe(tile)
  expect(hostReads()).toHaveLength(1)
  expect(readLocalFile).not.toHaveBeenCalled()
})
