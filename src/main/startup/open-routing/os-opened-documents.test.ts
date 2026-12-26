// @orca-isolated-worker -- vi.mock replaces floating workspace directory lookup (Electron userData).
// #78727: OS Open With accepts extensions claimed by approved plugin custom editors, without loosening core guards.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiscoveredPlugin } from '../../plugins/discovery/plugin-discovery'
import {
  MAX_PENDING_OS_OPENED_DOCUMENTS,
  OsOpenedDocumentState,
  documentPathsFromArguments
} from './os-opened-documents'
import {
  canCaptureOsOpenedDocument,
  publishOsOpenedDocumentsForState,
  resolveOsOpenedDocumentsForState,
  type OsOpenedPluginService,
  type OsOpenedPluginState,
  type OsOpenedPublishState
} from './os-opened-plugin-editors'

const tempDirs: string[] = []
let floatingRoot = ''

vi.mock('../../workspaces/paths/floating-workspace-directory', () => ({
  ensureDefaultFloatingWorkspacePath: async () => floatingRoot
}))

function pluginWithEditors(
  editors: {
    id: string
    extensions: string[]
    filenames?: string[]
    priority?: 'default' | 'option'
  }[]
): DiscoveredPlugin {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only manifest validity and customEditors.
  return {
    pluginKey: 'stablyai.orca-docx',
    rootDir: '/plugins/stablyai.orca-docx',
    isDev: false,
    contentHash: 'hash-1',
    consentFingerprint: 'fp-1',
    manifest: {
      manifestVersion: 2,
      name: 'Word Document Viewer',
      version: '2.0.1',
      capabilities: [],
      contributes: {
        customEditors: editors.map((editor) => ({
          id: editor.id,
          title: editor.id,
          extensions: editor.extensions,
          filenames: editor.filenames ?? [],
          ...(editor.priority ? { priority: editor.priority } : {})
        }))
      }
    }
  } as unknown as DiscoveredPlugin
}

function fakePluginService(
  plugins: readonly DiscoveredPlugin[],
  options: {
    approved?: boolean
    whenReady?: () => Promise<void>
  } = {}
): OsOpenedPluginService {
  return {
    getDiscovered: () => plugins,
    isApprovedPlugin: () => options.approved ?? true,
    whenReady: options.whenReady ?? (async () => {})
  }
}

beforeEach(async () => {
  floatingRoot = await mkdtemp(path.join(tmpdir(), 'orca-os-open-'))
  tempDirs.push(floatingRoot)
})

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('OS-opened plugin custom editors (#78727)', () => {
  it('accepts .docx/.xlsx from an approved default custom editor and opens existing files', async () => {
    const docxPath = path.join(floatingRoot, 'report.docx')
    const xlsxPath = path.join(floatingRoot, 'sheet.xlsx')
    const unmatchedPath = path.join(floatingRoot, 'archive.bin')
    await Promise.all([
      writeFile(docxPath, 'docx'),
      writeFile(xlsxPath, 'xlsx'),
      writeFile(unmatchedPath, 'bin')
    ])

    const service = fakePluginService([
      pluginWithEditors([{ id: 'docx', extensions: ['.docx', '.xlsx'] }])
    ])
    const state: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: service,
        pendingPluginInitialization: null,
        ensurePluginsInitialized: async () => null
      }
    }
    expect(canCaptureOsOpenedDocument(state, docxPath)).toBe('pending')
    const docs = await resolveOsOpenedDocumentsForState(state, [docxPath, xlsxPath, unmatchedPath])
    expect(docs.map((doc) => path.resolve(doc.filePath))).toEqual([
      path.resolve(docxPath),
      path.resolve(xlsxPath)
    ])
    expect(canCaptureOsOpenedDocument(state, docxPath)).toBe(true)
    expect(canCaptureOsOpenedDocument(state, unmatchedPath)).toBe(false)
  })

  it('rejects unapproved, option-priority, disabled-plugin, and core file types', async () => {
    const docxPath = path.join(floatingRoot, 'notes.docx')
    const jsPath = path.join(floatingRoot, 'index.js')
    const jsonPath = path.join(floatingRoot, 'data.json')
    const envPath = path.join(floatingRoot, '.env')
    const secretEnvPath = path.join(floatingRoot, 'secret.env')
    const pkgPath = path.join(floatingRoot, 'package.json')
    await Promise.all([
      writeFile(docxPath, 'docx'),
      writeFile(jsPath, 'js'),
      writeFile(jsonPath, '{}'),
      writeFile(envPath, 'KEY=1'),
      writeFile(secretEnvPath, 'KEY=2'),
      writeFile(pkgPath, '{}')
    ])

    const unapprovedState: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: fakePluginService(
          [pluginWithEditors([{ id: 'd', extensions: ['.docx'] }])],
          {
            approved: false
          }
        ),
        pendingPluginInitialization: null,
        ensurePluginsInitialized: async () => null
      }
    }
    expect(await resolveOsOpenedDocumentsForState(unapprovedState, [docxPath])).toEqual([])

    const optionState: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: fakePluginService([
          pluginWithEditors([{ id: 'd', extensions: ['.docx'], priority: 'option' }])
        ]),
        pendingPluginInitialization: null,
        ensurePluginsInitialized: async () => null
      }
    }
    expect(await resolveOsOpenedDocumentsForState(optionState, [docxPath])).toEqual([])

    const disabledState: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: null,
        pendingPluginInitialization: null,
        ensurePluginsInitialized: async () => null
      }
    }
    expect(canCaptureOsOpenedDocument(disabledState, docxPath)).toBe(false)
    expect(await resolveOsOpenedDocumentsForState(disabledState, [docxPath])).toEqual([])

    const coreGuardState: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: fakePluginService([
          pluginWithEditors([
            {
              id: 'core',
              extensions: ['.js', '.json', '.env'],
              filenames: ['.env', 'package.json']
            }
          ])
        ]),
        pendingPluginInitialization: null,
        ensurePluginsInitialized: async () => null
      }
    }
    expect(
      await resolveOsOpenedDocumentsForState(coreGuardState, [
        jsPath,
        jsonPath,
        envPath,
        secretEnvPath,
        pkgPath
      ])
    ).toEqual([])
  })

  it('queues cold-start .docx while pending, skips dev scripts, and awaits plugin startup on resolve', async () => {
    const docxPath = path.join(floatingRoot, 'cold-start.docx')
    const mdPath = path.join(floatingRoot, 'notes.md')
    const scriptPath = path.join(floatingRoot, 'main.js')
    await Promise.all([
      writeFile(docxPath, 'docx'),
      writeFile(mdPath, '# notes'),
      writeFile(scriptPath, 'js')
    ])

    const pluginInit = Promise.withResolvers<void>()
    const pluginReady = Promise.withResolvers<void>()
    const service = fakePluginService([pluginWithEditors([{ id: 'd', extensions: ['.docx'] }])], {
      whenReady: () => pluginReady.promise
    })
    const state: OsOpenedPluginState = {
      firstWindowStartupServicesReady: new Promise<void>(() => {}),
      core: {
        pluginService: null,
        pendingPluginInitialization: null,
        ensurePluginsInitialized: null
      }
    }

    const queue = new OsOpenedDocumentState()
    const noise = Array.from({ length: MAX_PENDING_OS_OPENED_DOCUMENTS + 4 }, (_, i) =>
      path.join(floatingRoot, `noise-${i}.bin`)
    )
    expect(
      queue.capture([...noise, mdPath, docxPath, scriptPath, '--flag'], undefined, (p) =>
        canCaptureOsOpenedDocument(state, p)
      )
    ).toBe(true)
    const pending = queue.consume()
    expect(pending[0]).toBe(path.normalize(mdPath))
    expect(pending).not.toContain(path.normalize(scriptPath))
    expect(pending).not.toContain(path.normalize(docxPath))

    const docxQueue = new OsOpenedDocumentState()
    expect(
      docxQueue.capture([docxPath, scriptPath, '--flag'], undefined, (p) =>
        canCaptureOsOpenedDocument(state, p)
      )
    ).toBe(true)
    const docxPending = docxQueue.consume()
    expect(docxPending).toEqual([path.normalize(docxPath)])
    state.core.pendingPluginInitialization = pluginInit.promise
    const resolvedPromise = resolveOsOpenedDocumentsForState(state, docxPending)

    state.core.pluginService = service
    state.core.ensurePluginsInitialized = async () => null
    pluginInit.resolve()
    state.core.pendingPluginInitialization = null
    pluginReady.resolve()

    const docs = await resolvedPromise
    expect(docs.map((doc) => path.resolve(doc.filePath))).toEqual([path.resolve(docxPath)])
  })

  it('handles whenReady rejections cleanly and still opens built-in .md/.csv/.tsv files', async () => {
    const mdPath = path.join(floatingRoot, 'readme.md')
    const csvPath = path.join(floatingRoot, 'table.csv')
    const tsvPath = path.join(floatingRoot, 'table.tsv')
    const docxPath = path.join(floatingRoot, 'bad.docx')
    await Promise.all([
      writeFile(mdPath, '# hi'),
      writeFile(csvPath, 'a,b'),
      writeFile(tsvPath, 'a\tb'),
      writeFile(docxPath, 'docx')
    ])
    const rejectedService = fakePluginService(
      [pluginWithEditors([{ id: 'd', extensions: ['.docx'] }])],
      { whenReady: () => Promise.reject(new Error('discovery failed')) }
    )
    const state: OsOpenedPluginState = {
      firstWindowStartupServicesReady: new Promise<void>(() => {}),
      core: {
        pluginService: rejectedService,
        pendingPluginInitialization: null,
        ensurePluginsInitialized: async () => null
      }
    }
    expect(canCaptureOsOpenedDocument(state, docxPath)).toBe('pending')
    const docs = await resolveOsOpenedDocumentsForState(state, [mdPath, csvPath, tsvPath, docxPath])
    expect(docs.map((doc) => path.resolve(doc.filePath))).toEqual([
      path.resolve(mdPath),
      path.resolve(csvPath),
      path.resolve(tsvPath)
    ])
  })

  it('resolves built-in .md/.csv/.tsv without waiting on startup or plugins', async () => {
    const mdPath = path.join(floatingRoot, 'readme.md')
    await writeFile(mdPath, '# hi')
    const never = new Promise<void>(() => {})
    const state: OsOpenedPluginState = {
      firstWindowStartupServicesReady: never,
      core: {
        pluginService: null,
        pendingPluginInitialization: never,
        ensurePluginsInitialized: null
      }
    }
    const docs = await resolveOsOpenedDocumentsForState(state, [mdPath])
    expect(docs.map((doc) => path.resolve(doc.filePath))).toEqual([path.resolve(mdPath)])
  })

  it('preserves file:// URL decoding, flag skipping, dedupe, and queue cap', () => {
    expect(
      documentPathsFromArguments(
        ['--open', 'relative.md', 'file:///tmp/a%20b.md', '/tmp/a b.md', '/tmp/x.bin'],
        'linux'
      )
    ).toEqual(['/tmp/a b.md'])

    const queue = new OsOpenedDocumentState()
    const many = Array.from(
      { length: MAX_PENDING_OS_OPENED_DOCUMENTS + 5 },
      (_, i) => `/tmp/f${i}.md`
    )
    expect(queue.capture(many)).toBe(true)
    expect(queue.consume()).toHaveLength(MAX_PENDING_OS_OPENED_DOCUMENTS)
  })

  it('returns false when a full plugin queue drops a new distinct candidate while still claiming duplicates', () => {
    const queue = new OsOpenedDocumentState()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const filled = Array.from({ length: MAX_PENDING_OS_OPENED_DOCUMENTS }, (_, i) =>
        path.join(floatingRoot, `queued-${i}.docx`)
      )
      const overflow = path.join(floatingRoot, 'overflow.docx')
      const publish = vi.fn()
      expect(queue.capture(filled, publish, () => 'pending')).toBe(true)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(queue.capture([overflow], publish, () => 'pending')).toBe(false)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(queue.capture([filled[0]!], publish, () => 'pending')).toBe(true)
      expect(publish).toHaveBeenCalledTimes(2)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(queue.consumePluginCandidates()).toHaveLength(MAX_PENDING_OS_OPENED_DOCUMENTS)
    } finally {
      warn.mockRestore()
    }
  })

  it('delivers built-ins without waiting for plugins, keeps separate 32-file budgets, and restores across reload', async () => {
    const mdPaths = await Promise.all(
      Array.from({ length: MAX_PENDING_OS_OPENED_DOCUMENTS }, async (_, i) => {
        const p = path.join(floatingRoot, `note-${i}.md`)
        await writeFile(p, `# ${i}`)
        return p
      })
    )
    const docxPath = path.join(floatingRoot, 'extra.docx')
    await writeFile(docxPath, 'docx')
    const pluginInit = Promise.withResolvers<void>()
    const service = fakePluginService([pluginWithEditors([{ id: 'd', extensions: ['.docx'] }])])
    const sent: string[][] = []
    const queue = new OsOpenedDocumentState()
    const state: OsOpenedPublishState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: service,
        pendingPluginInitialization: pluginInit.promise,
        ensurePluginsInitialized: async () => null
      },
      osOpenedDocuments: queue,
      osDocumentOpenListenerReady: true
    }
    queue.capture([...mdPaths, docxPath], undefined, (p) => canCaptureOsOpenedDocument(state, p))
    publishOsOpenedDocumentsForState(state, () => ({
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (_channel, docs) => sent.push(docs.map((doc) => path.resolve(doc.filePath)))
      }
    }))
    await vi.waitFor(() => {
      expect(sent).toHaveLength(1)
    })
    expect(sent[0]).toHaveLength(MAX_PENDING_OS_OPENED_DOCUMENTS)
    pluginInit.resolve()
    await vi.waitFor(() => {
      expect(sent).toHaveLength(2)
    })
    expect(sent[1]).toEqual([path.resolve(docxPath)])

    // Reload during pending plugin resolution restores the plugin batch instead of dropping it.
    const reloadInit = Promise.withResolvers<void>()
    state.core.pendingPluginInitialization = reloadInit.promise
    queue.capture([docxPath], undefined, (p) => canCaptureOsOpenedDocument(state, p))
    publishOsOpenedDocumentsForState(state, () => ({
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (_channel, docs) => sent.push(docs.map((doc) => path.resolve(doc.filePath)))
      }
    }))
    state.osDocumentOpenListenerReady = false
    reloadInit.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(queue.consumePluginCandidates()).toEqual([path.normalize(docxPath)])
  })

  it('supports compound suffixes, unsettled refreshes, sidecar handoff, and backend-owner mode', async () => {
    const excalidrawPath = path.join(floatingRoot, 'drawing.excalidraw.json')
    const docxPath = path.join(floatingRoot, 'sidecar.docx')
    const pkgPath = path.join(floatingRoot, 'package.json')
    const jsPath = path.join(floatingRoot, 'index.js')
    await Promise.all([
      writeFile(excalidrawPath, '{}'),
      writeFile(docxPath, 'docx'),
      writeFile(pkgPath, '{}'),
      writeFile(jsPath, 'js')
    ])

    // Compound suffix stays pending; package.json and index.js are rejected immediately.
    const pendingState: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: null,
        pendingPluginInitialization: null,
        ensurePluginsInitialized: null
      }
    }
    expect(canCaptureOsOpenedDocument(pendingState, excalidrawPath)).toBe('pending')
    expect(canCaptureOsOpenedDocument(pendingState, pkgPath)).toBe(false)
    expect(canCaptureOsOpenedDocument(pendingState, jsPath)).toBe(false)

    // Unsettled refresh returns 'pending' even after initial readiness completed.
    const refresh = Promise.withResolvers<void>()
    const refreshingService: OsOpenedPluginService = {
      ...fakePluginService([]),
      getLatestRefresh: () => refresh.promise
    }
    const refreshingState: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: refreshingService,
        pendingPluginInitialization: null,
        ensurePluginsInitialized: async () => null
      }
    }
    await resolveOsOpenedDocumentsForState(refreshingState, [docxPath])
    expect(canCaptureOsOpenedDocument(refreshingState, docxPath)).toBe('pending')
    refresh.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(canCaptureOsOpenedDocument(refreshingState, docxPath)).toBe(false)

    // Sidecar handoff keeps .docx even when sidecar plugins are disabled.
    const sidecarDisabledState: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: null,
        pendingPluginInitialization: null,
        ensurePluginsInitialized: async () => null
      }
    }
    expect(canCaptureOsOpenedDocument(sidecarDisabledState, docxPath)).toBe(false)
    expect(
      canCaptureOsOpenedDocument(sidecarDisabledState, docxPath, { sidecarHandoff: true })
    ).toBe('pending')

    // Main-owned usage backend never serves plugins.list or holds non-built-in paths pending.
    const usageCall = vi.fn(async () => ({ ok: true, result: [] }))
    const usageBackendState: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      backend: { role: 'usage', callRuntimeControl: usageCall },
      core: {
        pluginService: null,
        pendingPluginInitialization: null,
        ensurePluginsInitialized: async () => null
      }
    }
    expect(canCaptureOsOpenedDocument(usageBackendState, excalidrawPath)).toBe(false)
    expect(await resolveOsOpenedDocumentsForState(usageBackendState, [excalidrawPath])).toEqual([])
    expect(usageCall).not.toHaveBeenCalled()

    // Backend-owner mode queries plugins.list and accepts only live default editors.
    const runtimeCall = vi.fn(async () => ({
      ok: true,
      result: [
        {
          status: 'disabled',
          customEditors: [{ extensions: ['.docx'], filenames: [], priority: 'default' }]
        },
        {
          status: 'running',
          customEditors: [{ extensions: ['.excalidraw.json'], filenames: [], priority: 'default' }]
        }
      ]
    }))
    const backendState: OsOpenedPluginState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      backend: { role: 'runtime', callRuntimeControl: runtimeCall },
      core: {
        pluginService: null,
        pendingPluginInitialization: null,
        ensurePluginsInitialized: null
      }
    }
    expect(canCaptureOsOpenedDocument(backendState, excalidrawPath)).toBe('pending')
    const docs = await resolveOsOpenedDocumentsForState(backendState, [docxPath, excalidrawPath])
    expect(runtimeCall).toHaveBeenCalledExactlyOnceWith('runtime-call.dispatch', {
      method: 'plugins.list',
      params: null,
      connectionId: 'os-open-main'
    })
    expect(docs.map((doc) => path.resolve(doc.filePath))).toEqual([path.resolve(excalidrawPath)])
  })

  it('resumes delivery to a ready replacement window after late restore without reusing destroyed windows', async () => {
    const docxPath = path.join(floatingRoot, 'late-restore.docx')
    await writeFile(docxPath, 'docx')

    const pluginInit = Promise.withResolvers<void>()
    const service = fakePluginService([pluginWithEditors([{ id: 'd', extensions: ['.docx'] }])])
    const queue = new OsOpenedDocumentState()
    const state: OsOpenedPublishState = {
      firstWindowStartupServicesReady: Promise.resolve(),
      core: {
        pluginService: service,
        pendingPluginInitialization: pluginInit.promise,
        ensurePluginsInitialized: async () => null
      },
      osOpenedDocuments: queue,
      osDocumentOpenListenerReady: true
    }

    let windowADestroyed = false
    const sentA: string[][] = []
    const sentB: string[][] = []
    const windowA = {
      isDestroyed: () => windowADestroyed,
      webContents: {
        isDestroyed: () => windowADestroyed,
        send: (_channel: string, docs: { filePath: string }[]) =>
          sentA.push(docs.map((doc) => path.resolve(doc.filePath)))
      }
    }
    const windowB = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (_channel: string, docs: { filePath: string }[]) =>
          sentB.push(docs.map((doc) => path.resolve(doc.filePath)))
      }
    }
    let activeWindow: typeof windowA | null = windowA

    queue.capture([docxPath], undefined, (p) => canCaptureOsOpenedDocument(state, p))
    publishOsOpenedDocumentsForState(state, () => activeWindow)

    // Window A closes while window B mounts and completes its pull before resolution finishes.
    windowADestroyed = true
    activeWindow = windowB
    state.osDocumentOpenListenerReady = true

    pluginInit.resolve()
    await vi.waitFor(() => {
      expect(sentB).toEqual([[path.resolve(docxPath)]])
    })
    expect(sentA).toEqual([])

    // An already-destroyed window must not consume queued documents.
    activeWindow = windowA
    queue.capture([docxPath], undefined, (p) => canCaptureOsOpenedDocument(state, p))
    publishOsOpenedDocumentsForState(state, () => activeWindow)
    expect(queue.consumePluginCandidates()).toEqual([path.normalize(docxPath)])
  })
})
