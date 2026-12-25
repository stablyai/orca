// A host's snapshot that leaves a workspace out proves no removal, so its unsaved texts stay.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import {
  snapshotMapFromRemoteCache,
  extractRemoteStructuralDelta
} from './remote-server-layout-types'
import { applyRemoteDesktopOverlayPatch } from './remote-server-overlay-drafts'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'

const ENV = 'env-missing'
const [HERE, AWAY] = ['repo::/here', 'repo::/away']
const file = (ws: string) => ({
  filePath: `${ws.slice(6)}/a.txt`,
  relativePath: 'a.txt',
  worktreeId: ws,
  language: 'plaintext'
})
const keyOf = (ws: string) => pureClientDraftTabKey(ws, file(ws).filePath)

let profileDir: string
let partitions: RemoteServerPureClientPartitions
let cache: RemoteServerLayoutCache
let seq = 0

function hostLists(epoch: string, ...workspaces: string[]): void {
  const applied = cache.applyFrame({
    type: 'snapshot',
    epoch,
    seq: ++seq,
    workspaces: workspaces.map((key) => ({
      key,
      layout: {
        worktreeId: key,
        groups: [{ id: 'g', tabIds: ['tab'] }],
        tabs: [
          {
            id: 'tab',
            kind: 'editor',
            entityId: file(key).filePath,
            executionHostId: 'local',
            createdAt: 1,
            customTitle: null,
            color: null
          }
        ],
        editorFiles: [file(key)],
        browserTabs: []
      }
    }))
  })
  if (applied.kind === 'resync') {
    throw new Error(applied.reason)
  }
  const delta = extractRemoteStructuralDelta(applied)
  if (delta) {
    partitions.noteCacheCommit(ENV, cache, delta)
  }
}

const send = (patch: PureClientDesktopOverlayPatch): boolean =>
  applyRemoteDesktopOverlayPatch(
    { cacheFor: () => cache, shareForWindow: () => ({ kind: 'all' }), partitions },
    ENV,
    MAIN_WINDOW_KEY,
    patch
  )
const keptTexts = (): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts ?? {}).map(
      ([ws, files]) => [ws, files[0]?.dirtyDraftContent]
    )
  )

beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'missing-workspace-'))
  partitions = new RemoteServerPureClientPartitions()
  partitions.initialize(profileDir, { getLiveWindowKeys: () => [MAIN_WINDOW_KEY] })
  await partitions.ready()
  partitions.onPureClientActivated(ENV)
  cache = new RemoteServerLayoutCache(ENV)
  hostLists('epoch-1', HERE, AWAY)
  partitions.setHandoverSettled(ENV, true, snapshotMapFromRemoteCache(cache))
  for (const ws of [HERE, AWAY]) {
    send({ draftsSet: { [keyOf(ws)]: { ...file(ws), dirtyDraftContent: `typed in ${ws}` } } })
  }
})
afterEach(() => {
  partitions.dispose()
  rmSync(profileDir, { recursive: true, force: true })
})

it.each([
  ['one workspace is missing', 'epoch-1', [HERE]],
  ['one workspace is missing after a host restart', 'epoch-2', [HERE]],
  ['the list is empty', 'epoch-1', []],
  ['the list is empty after a host restart', 'epoch-2', []]
])('keeps the unsaved texts while %s', (_name, epoch, listed) => {
  hostLists(epoch, ...listed)
  expect(keptTexts()).toEqual({ [HERE]: `typed in ${HERE}`, [AWAY]: `typed in ${AWAY}` })
})

it('keeps a text the window lets go of because the host left its workspace out', () => {
  hostLists('epoch-1', HERE)
  send({ draftsSet: { [keyOf(AWAY)]: { ...file(AWAY), dirtyDraftContent: 'last words' } } })
  send({ draftsRemove: [keyOf(AWAY)] })
  expect(keptTexts()[AWAY]).toBe('last words')
})
