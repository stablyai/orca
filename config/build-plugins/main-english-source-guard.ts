import { readFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import type { Plugin, Rollup } from 'vite'

const REGISTRY_PATH = resolve('src/main/plugins/contributions/plugin-language-pack-registry.ts')
const ENGLISH_SOURCE_PATH = resolve('src/renderer/src/i18n/locales/en.json')
const ENGLISH_ASSET_IMPORT_RE = /\/src\/renderer\/src\/i18n\/locales\/en\.json\?asset$/
const ENGLISH_ASSET_FILE_RE = /^chunks\/en-[\w-]+\.json$/
const ENGLISH_ASSET_LITERAL_RE = /(['"`])((?:\.{1,2}\/)+(?:[\w.-]+\/)*en-[\w-]+\.json)\1/g

type ModuleGraphInfo = { dynamicallyImportedIds: readonly string[] } | null

export type EnglishSourceBundleChunk = {
  fileName: string
  moduleIds: readonly string[]
  code: string
}

export type EnglishSourceBundleAsset = {
  fileName: string
  source: string | Uint8Array
}

function normalizeModuleId(id: string): string {
  return id.replaceAll('\\', '/')
}

/** Returns the registry's single `en.json?asset` module id. */
export function checkMainEnglishSourceGraph(input: {
  registryPath?: string
  moduleIds: Iterable<string>
  moduleInfo: (id: string) => ModuleGraphInfo
}): string {
  const registryPath = resolve(input.registryPath ?? REGISTRY_PATH)
  const registryId = [...input.moduleIds].find((id) => resolve(id) === registryPath)
  if (registryId === undefined) {
    throw new Error(`[main-english-source-guard] ${registryPath} is not in the main module graph`)
  }
  const info = input.moduleInfo(registryId)
  if (!info) {
    throw new Error(`[main-english-source-guard] no module metadata for ${registryId}`)
  }
  const assetIds = info.dynamicallyImportedIds.filter((id) =>
    ENGLISH_ASSET_IMPORT_RE.test(normalizeModuleId(id))
  )
  if (assetIds.length !== 1) {
    throw new Error(
      `[main-english-source-guard] the language-pack registry must dynamically import en.json?asset ` +
        `exactly once; found ${assetIds.length}`
    )
  }
  return assetIds[0]
}

function sourceBytes(source: string | Uint8Array): Buffer {
  return typeof source === 'string' ? Buffer.from(source, 'utf8') : Buffer.from(source)
}

function englishAssetLiterals(code: string): string[] {
  return [...new Set([...code.matchAll(ENGLISH_ASSET_LITERAL_RE)].map((match) => match[2]))]
}

/** Returns the stub chunk's file name once the asset, its bytes and the stub's reference all agree. */
export function checkMainEnglishSourceBundle(input: {
  assetModuleId: string
  chunks: readonly EnglishSourceBundleChunk[]
  assets: readonly EnglishSourceBundleAsset[]
  sourceBytes: Uint8Array
}): { assetFileName: string; stubFileName: string } {
  const fail = (message: string): never => {
    throw new Error(`[main-english-source-guard] ${message}`)
  }
  const assets = input.assets.filter((asset) => ENGLISH_ASSET_FILE_RE.test(asset.fileName))
  if (assets.length !== 1) {
    fail(`expected exactly one emitted chunks/en-*.json asset; found ${assets.length}`)
  }
  const [asset] = assets
  if (!sourceBytes(asset.source).equals(Buffer.from(input.sourceBytes))) {
    fail(`${asset.fileName} differs from src/renderer/src/i18n/locales/en.json`)
  }
  const assetModuleId = normalizeModuleId(input.assetModuleId)
  const stubs = input.chunks.filter((chunk) =>
    chunk.moduleIds.some((id) => normalizeModuleId(id) === assetModuleId)
  )
  if (stubs.length !== 1) {
    fail(`expected exactly one chunk to contain ${assetModuleId}; found ${stubs.length}`)
  }
  const [stub] = stubs
  const stubLiterals = englishAssetLiterals(stub.code)
  if (stubLiterals.length !== 1) {
    fail(`${stub.fileName} must reference exactly one en-*.json path; found ${stubLiterals.length}`)
  }
  const resolved = posix.join(posix.dirname(stub.fileName), stubLiterals[0])
  if (resolved !== asset.fileName) {
    fail(`${stub.fileName} references ${stubLiterals[0]} (${resolved}), not ${asset.fileName}`)
  }
  for (const chunk of input.chunks) {
    if (chunk !== stub) {
      const literals = englishAssetLiterals(chunk.code)
      if (literals.length > 0) {
        fail(`${chunk.fileName} unexpectedly references ${literals.join(', ')}`)
      }
    }
  }
  return { assetFileName: asset.fileName, stubFileName: stub.fileName }
}

/** Fails a main build unless the registry's English source ships byte-identical and correctly linked. */
export function createMainEnglishSourceGuardPlugin(): Plugin {
  let active = false
  let assetModuleId: string | undefined
  return {
    name: 'orca-main-english-source-guard',
    buildStart() {
      active = false
      assetModuleId = undefined
      if (this.meta.watchMode) {
        return
      }
      active = true
    },
    buildEnd(error) {
      if (error || !active) {
        return
      }
      assetModuleId = checkMainEnglishSourceGraph({
        moduleIds: this.getModuleIds(),
        moduleInfo: (id) => this.getModuleInfo(id)
      })
    },
    generateBundle(_options, bundle: Rollup.OutputBundle) {
      if (!active) {
        return
      }
      if (assetModuleId === undefined) {
        throw new Error(
          '[main-english-source-guard] buildEnd did not record the en.json?asset module'
        )
      }
      const items = Object.values(bundle)
      const { assetFileName, stubFileName } = checkMainEnglishSourceBundle({
        assetModuleId,
        chunks: items.filter((item): item is Rollup.OutputChunk => item.type === 'chunk'),
        assets: items.filter((item): item is Rollup.OutputAsset => item.type === 'asset'),
        sourceBytes: readFileSync(ENGLISH_SOURCE_PATH)
      })
      console.log(
        `[main-english-source-guard] OK — ${assetFileName} identical to en.json, ` +
          `linked from ${stubFileName}`
      )
    }
  }
}
