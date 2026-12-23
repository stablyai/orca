import { readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkMainEnglishSourceBundle,
  checkMainEnglishSourceGraph,
  createMainEnglishSourceGuardPlugin,
  type EnglishSourceBundleAsset,
  type EnglishSourceBundleChunk
} from '../../../build-plugins/main-english-source-guard'

const REGISTRY_ID = resolve('src/main/plugins/contributions/plugin-language-pack-registry.ts')
const ENGLISH_PATH = resolve('src/renderer/src/i18n/locales/en.json')
const ASSET_ID = `${ENGLISH_PATH}?asset`
const SOURCE = readFileSync(ENGLISH_PATH)
const ASSET_FILE = 'chunks/en-c2QOTtMJ.json'

function graph(dynamicImports: string[], moduleIds = [REGISTRY_ID, ASSET_ID]) {
  return {
    moduleIds,
    moduleInfo: (id: string) =>
      id === REGISTRY_ID || id.replaceAll('\\', '/') === REGISTRY_ID.replaceAll(sep, '/')
        ? { dynamicallyImportedIds: dynamicImports }
        : null
  }
}

function stubChunk(literal = './en-c2QOTtMJ.json'): EnglishSourceBundleChunk {
  return {
    fileName: 'chunks/main-lazy-misc-upJodPu8.js',
    moduleIds: [ASSET_ID],
    code: `IMe=(0,w.join)(__dirname,'${literal}')`
  }
}

const entryChunk: EnglishSourceBundleChunk = {
  fileName: 'index.js',
  moduleIds: [resolve('src/main/index.ts')],
  code: 'require("./chunks/main-runtime.js")'
}

function bundle(
  overrides: { chunks?: EnglishSourceBundleChunk[]; assets?: EnglishSourceBundleAsset[] } = {}
) {
  return {
    assetModuleId: ASSET_ID,
    chunks: overrides.chunks ?? [entryChunk, stubChunk()],
    assets: overrides.assets ?? [{ fileName: ASSET_FILE, source: new Uint8Array(SOURCE) }],
    sourceBytes: SOURCE
  }
}

describe('checkMainEnglishSourceGraph', () => {
  it('returns the single en.json?asset import of the registry', () => {
    expect(checkMainEnglishSourceGraph(graph([ASSET_ID]))).toBe(ASSET_ID)
  })

  it('accepts Windows separators in the asset id', () => {
    const windowsId = ASSET_ID.replaceAll('/', '\\')
    expect(checkMainEnglishSourceGraph(graph([windowsId]))).toBe(windowsId)
  })

  it('matches the registry by resolved path when the bundler reports forward slashes', () => {
    const forward = REGISTRY_ID.replaceAll(sep, '/')
    expect(checkMainEnglishSourceGraph(graph([ASSET_ID], [forward]))).toBe(ASSET_ID)
  })

  it.each([
    ['a plain en.json import', [ENGLISH_PATH], /found 0/],
    ['two asset imports', [ASSET_ID, ASSET_ID], /found 2/]
  ])('fails for %s', (_label, imports, message) => {
    expect(() => checkMainEnglishSourceGraph(graph(imports))).toThrow(message)
  })

  it('fails when the registry is not in the graph', () => {
    expect(() => checkMainEnglishSourceGraph(graph([ASSET_ID], [ASSET_ID]))).toThrow(
      /not in the main module graph/
    )
  })

  it('fails when the registry has no module metadata', () => {
    expect(() =>
      checkMainEnglishSourceGraph({ moduleIds: [REGISTRY_ID], moduleInfo: () => null })
    ).toThrow(/no module metadata/)
  })
})

describe('checkMainEnglishSourceBundle', () => {
  it('accepts a byte-identical asset linked from exactly one stub chunk', () => {
    expect(checkMainEnglishSourceBundle(bundle())).toEqual({
      assetFileName: ASSET_FILE,
      stubFileName: 'chunks/main-lazy-misc-upJodPu8.js'
    })
    expect(
      checkMainEnglishSourceBundle(
        bundle({ assets: [{ fileName: ASSET_FILE, source: SOURCE.toString('utf8') }] })
      ).assetFileName
    ).toBe(ASSET_FILE)
  })

  it('accepts Windows separators in chunk module ids', () => {
    const chunk = { ...stubChunk(), moduleIds: [ASSET_ID.replaceAll('/', '\\')] }
    expect(checkMainEnglishSourceBundle(bundle({ chunks: [entryChunk, chunk] })).stubFileName).toBe(
      chunk.fileName
    )
  })

  const mutated = Buffer.from(SOURCE)
  mutated[mutated.indexOf('"Loading…"') + 2] = 'X'.charCodeAt(0)

  it.each([
    ['a missing asset', bundle({ assets: [] }), /found 0/],
    [
      'two assets',
      bundle({
        assets: [
          { fileName: ASSET_FILE, source: SOURCE },
          { fileName: 'chunks/en-stale.json', source: SOURCE }
        ]
      }),
      /found 2/
    ],
    ['a mutated value', bundle({ assets: [{ fileName: ASSET_FILE, source: mutated }] }), /differs/],
    [
      'a whitespace-only difference',
      bundle({ assets: [{ fileName: ASSET_FILE, source: `${SOURCE.toString('utf8')}\n` }] }),
      /differs/
    ],
    ['an orphan asset', bundle({ chunks: [entryChunk] }), /exactly one chunk to contain/],
    [
      'a reference from the wrong directory',
      bundle({ chunks: [entryChunk, stubChunk('../en-c2QOTtMJ.json')] }),
      /references \.\.\/en-c2QOTtMJ\.json/
    ],
    [
      'a reference to another hash',
      bundle({ chunks: [entryChunk, stubChunk('./en-otherHash.json')] }),
      /not chunks\/en-c2QOTtMJ\.json/
    ],
    [
      'a second literal in the stub chunk',
      bundle({
        chunks: [
          entryChunk,
          { ...stubChunk(), code: `${stubChunk().code};x("./en-c2QOTtMJ.json","./en-old.json")` }
        ]
      }),
      /exactly one en-\*\.json path; found 2/
    ],
    [
      'an unrelated chunk reference',
      bundle({
        chunks: [stubChunk(), { ...entryChunk, code: 'load("./chunks/en-c2QOTtMJ.json")' }]
      }),
      /index\.js unexpectedly references/
    ]
  ])('fails for %s', (_label, input, message) => {
    expect(() => checkMainEnglishSourceBundle(input)).toThrow(message)
  })
})

describe('createMainEnglishSourceGuardPlugin', () => {
  /** The slice of Rolldown's plugin context these fixtures provide. */
  type GuardHookContext = {
    meta?: { watchMode: boolean }
    getModuleIds?: () => string[]
    getModuleInfo?: (id: string) => { dynamicallyImportedIds: string[] } | null
  }
  type GuardHook = (this: GuardHookContext, ...args: unknown[]) => unknown
  const isGuardHook = (hook: unknown): hook is GuardHook => typeof hook === 'function'
  /** The guard declares each hook as a plain function, so tests call it with a fixture context. */
  const callHook = (hook: unknown, context: GuardHookContext, ...args: unknown[]): unknown => {
    if (!isGuardHook(hook)) {
      throw new Error('plugin hook is not a function')
    }
    return hook.call(context, ...args)
  }
  const plugin = createMainEnglishSourceGuardPlugin
  const outputBundle = Object.fromEntries([
    [entryChunk.fileName, { type: 'chunk', ...entryChunk }],
    [stubChunk().fileName, { type: 'chunk', ...stubChunk() }],
    [ASSET_FILE, { type: 'asset', fileName: ASSET_FILE, source: new Uint8Array(SOURCE) }]
  ])
  const graphContext = (imports: string[]) => {
    const { moduleIds, moduleInfo } = graph(imports)
    return { getModuleIds: () => moduleIds, getModuleInfo: moduleInfo }
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('checks a non-watch build end to end', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const guard = plugin()
    callHook(guard.buildStart, { meta: { watchMode: false } })
    callHook(guard.buildEnd, graphContext([ASSET_ID]))
    callHook(guard.generateBundle, {}, {}, outputBundle)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[main-english-source-guard] OK'))
  })

  it('stays inactive in watch mode', () => {
    const guard = plugin()
    callHook(guard.buildStart, { meta: { watchMode: true } })
    expect(() => callHook(guard.buildEnd, graphContext([]))).not.toThrow()
    expect(() => callHook(guard.generateBundle, {}, {}, {})).not.toThrow()
  })

  it('leaves an earlier build failure as the reported error', () => {
    const guard = plugin()
    callHook(guard.buildStart, { meta: { watchMode: false } })
    expect(() => callHook(guard.buildEnd, graphContext([]), new Error('original'))).not.toThrow()
  })

  it('resets recorded state when a new build starts', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const guard = plugin()
    callHook(guard.buildStart, { meta: { watchMode: false } })
    callHook(guard.buildEnd, graphContext([ASSET_ID]))
    callHook(guard.generateBundle, {}, {}, outputBundle)

    callHook(guard.buildStart, { meta: { watchMode: false } })
    expect(() => callHook(guard.generateBundle, {}, {}, outputBundle)).toThrow(/did not record/)
    expect(() => callHook(guard.buildEnd, graphContext([]))).toThrow(/found 0/)
  })
})
