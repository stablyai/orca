import type * as Monaco from 'monaco-editor'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AppState } from '../../../types'
import { link, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { buildEditorSessionData } from '@/lib/workspace/persistence/workspace-session'
import { editorSavePrecondition } from '@/components/editor/save/queue/editor-save-disk-precondition'
import { buildHydratedEditorSessionState } from '../hydration/hydrated-editor-session-state'
import { workspaceSessionStateSchema } from '../../../../../../shared/workspace-session/workspace-session-schema'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { useAppStore } from '@/store/index'
import {
  clearPendingNavigationRestore,
  navigateEditorHistory
} from '@/lib/editor/navigation/monaco-navigation-history-controller'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { editorNavigationHistory } from '@/lib/editor/navigation/navigation-history'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import type { OpenFileOptions } from '../types/editor-files-slice'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const worktreeId = 'local-files'
const composedName = 'Caf\u00e9.md'
const decomposedName = 'Cafe\u0301.md'

let root: string
let store: ReturnType<typeof createTestStore>
let drawn: TabsDrawnFromMain | null = null

async function statFile({
  filePath
}: {
  filePath: string
}): ReturnType<Window['api']['fs']['stat']> {
  const entry = await stat(filePath, { bigint: true })
  return {
    size: Number(entry.size),
    isDirectory: false,
    mtime: 0,
    fileIdentity: `${entry.dev}:${entry.ino}`
  }
}

const stats = vi.fn(statFile)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-editor-identity-'))
  store = createTestStore()
  seedStore(store, {
    activeWorktreeId: worktreeId,
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: worktreeId, repoId: 'repo-1', path: root, hostId: 'local' })]
    }
  })
  stats.mockReset()
  vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
  vi.stubGlobal('window', {
    api: { fs: { stat: stats } },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout
  })
  drawn = await drawTabsFromMain(store)
})

afterEach(async () => {
  drawn?.close()
  drawn = null
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

function open(filePath: string, options: OpenFileOptions = { preview: false }) {
  return store.getState().openFile(
    {
      filePath,
      relativePath: basename(filePath),
      worktreeId,
      language: 'markdown',
      mode: 'edit'
    },
    options
  )
}

function openLink(filePath: string) {
  return store.getState().openFileForLink(
    {
      filePath,
      relativePath: basename(filePath),
      worktreeId,
      language: 'markdown',
      mode: 'edit'
    },
    { forceContentReload: true },
    null,
    undefined,
    beginLinkOpenRequest()
  )
}

async function writeAliasPair(
  onDiskName: string,
  otherName: string
): Promise<[onDisk: string, other: string]> {
  const onDisk = join(root, onDiskName)
  const other = join(root, otherName)
  await writeFile(onDisk, 'original')
  // Byte-exact volumes need a second directory entry to model APFS's insensitive lookup.
  if (!(await stat(other).catch(() => undefined))) {
    await link(onDisk, other)
  }
  return [onDisk, other]
}

function delayNextIdentity() {
  const ready = Promise.withResolvers<void>()
  stats.mockImplementationOnce(async (args) => {
    await ready.promise
    return statFile(args)
  })
  return () => ready.resolve()
}

it('keeps a linked draft bound to its original file even after restart', async () => {
  const source = join(root, 'policy.md')
  const alias = join(root, 'AGENTS.md')
  await writeFile(source, 'original')
  // Creating a Windows symlink can require elevation. Both links share the target identity.
  const createAlias = process.platform === 'win32' ? link : symlink
  await createAlias(source, alias)
  await open(alias)
  const identity = (await statFile({ filePath: alias })).fileIdentity
  store.getState().setLastKnownDiskSignature(alias, getDiskBaselineSignature('original'), identity)
  const plugin = { preview: false, resolveFileAliases: true }
  const release = delayNextIdentity()
  const pending = open(source, plugin)
  store.getState().markFileDirty(alias, true)
  store.getState().setEditorDraft(alias, 'unsaved')
  store.getState().setLastKnownDiskSignature(alias, getDiskBaselineSignature('original'))
  release()
  expect(await pending).toBe(alias)

  const { openFiles, editorDrafts } = store.getState()
  const session = workspaceSessionStateSchema.parse({
    activeRepoId: null,
    activeWorktreeId: worktreeId,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ...buildEditorSessionData(openFiles, editorDrafts, {}, {}, {})
  })

  const replacement = join(root, 'replacement.md')
  await writeFile(replacement, 'original')
  await rm(alias)
  await createAlias(replacement, alias)
  const restored = buildHydratedEditorSessionState(session, new Set([worktreeId]), worktreeId).state
  const draft = restored.openFiles[0]!
  expect(restored.editorDrafts[draft.id]).toBe('unsaved')
  expect(editorSavePrecondition(draft, 'autosave')).toMatchObject({
    kind: 'guarded',
    expectedFileIdentity: identity
  })
  expect(await open(replacement, plugin)).toBe(replacement)
  expect(store.getState().editorDrafts[alias]).toBe('unsaved')
})

describe('opening Unicode-equivalent and case-variant local Mac filenames', () => {
  it.each([
    [decomposedName, composedName],
    [composedName, decomposedName],
    // Git (core.ignorecase=true) keeps printing README.md after a case-only rename to Readme.md.
    ['Readme.md', 'README.md'],
    [composedName, 'CAF\u00c9.md'],
    [composedName, 'CAFE\u0301.md'],
    ['Stra\u00dfe.md', 'STRA\u1e9eE.md']
  ])('reuses the existing editor and its draft for %s opened as %s', async (first, second) => {
    const [firstPath, secondPath] = await writeAliasPair(first, second)
    const id = await open(firstPath)
    expect(id).toBe(firstPath)
    store.getState().setEditorDraft(firstPath, 'unsaved')

    expect(await open(secondPath)).toBe(id)
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([firstPath])
    expect(store.getState().editorDrafts[firstPath]).toBe('unsaved')
  })

  it('keeps two files separate when the volume stores both spellings', async ({ skip }) => {
    const decomposed = join(root, decomposedName)
    const composed = join(root, composedName)
    await writeFile(decomposed, 'first')
    if (await stat(composed).catch(() => undefined)) {
      skip('The volume resolves both names to the same file')
    }
    await writeFile(composed, 'second', { flag: 'wx' })

    expect(await open(decomposed)).not.toBe(await open(composed))
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([decomposed, composed])
  })

  it('keeps two files separate when the volume stores both letter cases', async ({ skip }) => {
    const lower = join(root, 'readme.md')
    const upper = join(root, 'README.md')
    await writeFile(lower, 'first')
    if (await stat(upper).catch(() => undefined)) {
      skip('The volume resolves both names to the same file')
    }
    await writeFile(upper, 'second', { flag: 'wx' })

    expect(await open(lower)).not.toBe(await open(upper))
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([lower, upper])
  })

  it('keeps both editor paths if the identity probe fails', async () => {
    const decomposed = join(root, decomposedName)
    const composed = join(root, composedName)
    const saved = await open(decomposed)
    expect(saved).toBe(decomposed)
    store.getState().setEditorDraft(decomposed, 'unsaved')

    expect(await open(composed)).not.toBe(saved)
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([decomposed, composed])
    expect(store.getState().editorDrafts[decomposed]).toBe('unsaved')
  })

  it('falls back to literal paths with a stat response from an older host', async () => {
    const [decomposed, composed] = await writeAliasPair(decomposedName, composedName)
    const id = await open(decomposed)
    stats.mockResolvedValueOnce({ size: 8, isDirectory: false, mtime: 0 })
    expect(await open(composed)).not.toBe(id)
    expect(store.getState().openFiles).toHaveLength(2)
  })

  it('keeps the newest permanent open selected when the older lookup completes first', async () => {
    const [firstOnDisk, firstAlias] = await writeAliasPair(decomposedName, composedName)
    const [secondOnDisk, secondAlias] = await writeAliasPair(
      'Re\u0301sume\u0301.md',
      'R\u00e9sum\u00e9.md'
    )
    const firstId = await open(firstOnDisk)
    const secondId = await open(secondOnDisk)
    const anchorId = await open(join(root, 'anchor.md'))
    const releaseFirst = delayNextIdentity()
    const openingFirst = open(firstAlias)
    const releaseSecond = delayNextIdentity()
    const openingSecond = open(secondAlias)

    releaseFirst()
    expect(await openingFirst).toBe(firstId)
    expect(store.getState().activeFileId).toBe(anchorId)

    releaseSecond()
    expect(await openingSecond).toBe(secondId)
    expect(store.getState().activeFileId).toBe(secondId)
  })

  it('withholds an obsolete navigation result even when the file opens in the background', async () => {
    const [decomposed, composed] = await writeAliasPair(decomposedName, composedName)
    const id = await open(decomposed)
    const release = delayNextIdentity()
    const opening = open(composed, { requireSelectionForResult: true })
    const newer = await open(join(root, 'newer.md'))

    release()
    expect(await opening).toBeUndefined()
    expect(store.getState().activeFileId).toBe(newer)
    expect(store.getState().openFiles.map((file) => file.id)).toEqual([id, newer])
  })

  it('keeps a file clicked while a link still waits for its case variant to be identified', async () => {
    const [onDisk, printed] = await writeAliasPair('Readme.md', 'README.md')
    const readme = await open(onDisk)
    const release = delayNextIdentity()
    const linking = openLink(printed)
    const clicked = await open(join(root, 'clicked.md'), { preview: true })
    await drawn!.settle()

    release()
    // undefined, not null: null reports a refused open to the user.
    expect(await linking).toBeUndefined()
    await drawn!.settle()
    expect(store.getState().activeFileId).toBe(clicked)
    expect(store.getState().pendingEditorFocusRequest?.fileId).not.toBe(readme)

    expect(await openLink(printed)).toMatchObject({ fileId: readme })
    await drawn!.settle()
    expect(store.getState().activeFileId).toBe(readme)
  })

  it.each([worktreeId, 'elsewhere'])(
    'keeps a pending alias selection only when activation lands in its workspace (%s)',
    async (destination) => {
      const [original, alias] = await writeAliasPair(decomposedName, composedName)
      const id = await open(original)
      const anchor = await open(join(root, 'anchor.md'))
      await drawn!.settle()
      store.setState({ activeWorktreeId: 'source' })
      const release = delayNextIdentity()
      const opening = open(alias)
      store.setState({ activeWorktreeId: destination })
      release()

      expect(await opening).toBe(id)
      await drawn!.settle()
      expect(store.getState().activeFileIdByWorktree[worktreeId]).toBe(
        destination === worktreeId ? id : anchor
      )
    }
  )

  it('reuses the editor view beside an active terminal group', async () => {
    const [decomposed, composed] = await writeAliasPair(decomposedName, composedName)
    const id = await open(decomposed)
    await drawn!.settle()
    const editor = store.getState().getActiveTab(worktreeId)!
    const terminal = store.getState().createUnifiedTabInSplit(worktreeId, 'terminal', {
      sourceGroupId: editor.groupId,
      splitDirection: 'right'
    })
    await drawn!.settle()
    expect(store.getState().getActiveTab(worktreeId)?.id).toBe(terminal?.id)

    expect(await open(composed, { preview: true })).toBe(id)
    await drawn!.settle()
    expect(store.getState().getActiveTab(worktreeId)?.id).toBe(editor.id)
    expect(store.getState().unifiedTabsByWorktree[worktreeId].map((tab) => tab.id)).toEqual([
      editor.id,
      terminal?.id
    ])
  })

  it('leaves a terminal selected when the editor preview lookup settles', async () => {
    const [decomposed, composed] = await writeAliasPair(decomposedName, composedName)
    const id = await open(decomposed)
    const release = delayNextIdentity()
    const opening = open(composed, { preview: true })

    store.getState().setActiveTabType('terminal', worktreeId)
    expect(store.getState().activeFileIdByWorktree[worktreeId]).toBe(id)
    release()

    expect(await opening).toBeUndefined()
    expect(store.getState().activeTabType).toBe('terminal')
  })

  it('keeps a permanent open after a new selection supersedes its pending preview', async () => {
    const [decomposed, composed] = await writeAliasPair(decomposedName, composedName)
    await open(decomposed, { preview: true })
    await drawn!.settle()
    const release = delayNextIdentity()
    const preview = open(composed, { preview: true })
    const permanent = open(composed, { preview: false })
    const latest = await open(join(root, 'later.md'), { preview: true })
    await drawn!.settle()

    release()
    expect(await preview).toBeUndefined()
    const kept = await permanent
    await drawn!.settle()
    expect(kept).toBe(composed)
    const keptView = store
      .getState()
      .unifiedTabsByWorktree[worktreeId].find((tab) => tab.entityId === kept)
    expect(keptView).toBeDefined()
    expect(keptView?.isPreview).not.toBe(true)
    expect(store.getState().activeFileId).toBe(latest)
  })

  it('keeps a newer history navigation restore active when a superseded async open settles', async () => {
    const wt = 'wt-nav-restore'
    const base = useAppStore.getState()
    const deferred = Promise.withResolvers<string | undefined>()
    const openFile = vi
      .fn<AppState['openFile']>()
      .mockReturnValueOnce(deferred.promise)
      .mockReturnValue('/repo/a.ts')
    useAppStore.setState({ openFile, setPendingEditorReveal: vi.fn() })
    editorNavigationHistory.clear(wt)
    for (const name of ['a.ts', 'b.ts', 'c.ts']) {
      editorNavigationHistory.record(
        {
          worktreeId: wt,
          filePath: `/repo/${name}`,
          relativePath: name,
          runtimeEnvironmentId: null,
          line: 10,
          column: 1
        },
        { forceNewEntry: true }
      )
    }
    const getPosition = vi.fn(() => ({ lineNumber: 1, column: 1 }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigateEditorHistory only reads getPosition() on cross-file navigation.
    const editor = { getPosition } as unknown as Monaco.editor.ICodeEditor
    const ctx = { worktreeId: wt, filePath: '/repo/c.ts', relativePath: 'c.ts' }
    try {
      expect(navigateEditorHistory('back', editor, ctx)).toBe(true)
      expect(navigateEditorHistory('back', editor, ctx)).toBe(true)
      deferred.resolve(undefined)
      await Promise.resolve()
      getPosition.mockClear()
      expect(navigateEditorHistory('forward', editor, ctx)).toBe(true)
      expect(getPosition).not.toHaveBeenCalled()
    } finally {
      clearPendingNavigationRestore()
      editorNavigationHistory.clear(wt)
      useAppStore.setState(base, true)
    }
  })
})
