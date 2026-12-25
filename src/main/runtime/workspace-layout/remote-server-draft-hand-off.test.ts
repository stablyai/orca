// Which copy of an unsaved text main keeps when a window lets go of it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { WorkspaceShare } from '../../../shared/window-ownership/group-share-derivation'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import { applyRemoteDesktopOverlayPatch } from './remote-server-overlay-drafts'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'

const ENV = 'env-hand-off'
const WS = 'repo::/ws'
const POP_OUT = 'pop-out'
const file = {
  filePath: '/ws/a.txt',
  relativePath: 'a.txt',
  worktreeId: WS,
  language: 'plaintext'
}
const KEY = pureClientDraftTabKey(WS, file.filePath)
const groups = (...ids: string[]): WorkspaceShare => ({ kind: 'groups', groupIds: new Set(ids) })

let profileDir: string
let partitions: RemoteServerPureClientPartitions
let cache: RemoteServerLayoutCache
let shares: Record<string, WorkspaceShare>

/** The server's layout: the groups that show the file. */
function showFileIn(...groupIds: string[]): void {
  cache = new RemoteServerLayoutCache(ENV)
  const applied = cache.applyFrame({
    type: 'snapshot',
    epoch: 'ep-1',
    seq: 1,
    workspaces: [
      {
        key: WS,
        layout: {
          worktreeId: WS,
          groups: ['g-1', 'g-2'].map((id) => ({
            id,
            tabIds: groupIds.includes(id) ? [`tab-${id}`] : []
          })),
          tabs: groupIds.map((id) => ({
            id: `tab-${id}`,
            kind: 'editor',
            entityId: file.filePath,
            executionHostId: 'local',
            createdAt: 1,
            customTitle: null,
            color: null
          })),
          editorFiles: groupIds.length > 0 ? [file] : [],
          browserTabs: []
        }
      }
    ]
  })
  expect(applied.kind).toBe('reset')
}

const send = (windowKey: string, patch: PureClientDesktopOverlayPatch): boolean =>
  applyRemoteDesktopOverlayPatch(
    {
      cacheFor: () => cache,
      shareForWindow: (key) => shares[key] ?? { kind: 'none' },
      partitions
    },
    ENV,
    windowKey,
    patch
  )
const type = (windowKey: string, text: string): boolean =>
  send(windowKey, { draftsSet: { [KEY]: { ...file, dirtyDraftContent: text } } })
const leave = (windowKey: string): boolean => send(windowKey, { draftsRemove: [KEY] })
const saveOrDiscard = (windowKey: string): boolean =>
  send(windowKey, { draftsRemove: [KEY], draftsEnded: [KEY] })
const keptText = (): string | undefined =>
  partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts?.[WS]?.[0]?.dirtyDraftContent

beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'draft-hand-off-'))
  partitions = new RemoteServerPureClientPartitions()
  partitions.initialize(profileDir, { getLiveWindowKeys: () => [MAIN_WINDOW_KEY, POP_OUT] })
  await partitions.ready()
  partitions.onPureClientActivated(ENV)
  shares = { [MAIN_WINDOW_KEY]: groups('g-1'), [POP_OUT]: groups('g-2') }
})

afterEach(() => {
  partitions.dispose()
  rmSync(profileDir, { recursive: true, force: true })
})

it('forgets a text saved or discarded here while another window shows the file', () => {
  showFileIn('g-2')
  type(MAIN_WINDOW_KEY, 'left')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBe('left')

  type(MAIN_WINDOW_KEY, 'discarded')
  saveOrDiscard(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()
})

it('forgets a removed text whose file this window still shows, or no window shows', () => {
  showFileIn('g-1', 'g-2')
  type(MAIN_WINDOW_KEY, 'saved')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()

  showFileIn()
  type(MAIN_WINDOW_KEY, 'closed')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()

  shares = { [MAIN_WINDOW_KEY]: { kind: 'none' } }
  type(MAIN_WINDOW_KEY, 'closed')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()
})

it('forgets a removed text in the window that shows the whole workspace', () => {
  showFileIn('g-1')
  shares = { [MAIN_WINDOW_KEY]: { kind: 'all' } }
  type(MAIN_WINDOW_KEY, 'saved')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()
})

it('keeps no older copy once the new window stored a newer text', () => {
  showFileIn('g-2')
  type(MAIN_WINDOW_KEY, 'older')
  type(POP_OUT, 'newer')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBe('newer')

  showFileIn('g-1', 'g-2')
  shares = { [MAIN_WINDOW_KEY]: groups('g-2'), [POP_OUT]: { kind: 'none' } }
  saveOrDiscard(POP_OUT)
  expect(keptText()).toBeUndefined()
})
