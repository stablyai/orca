import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { disposeWatcherProcess } from '../../filesystem/watcher-process/parcel-watcher-process'
import { pluginManifestSchema, type PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import { assertPlainTreeSitterParser } from '#shared/plugins/artifacts/plugin-navigation-grammar-artifact'
import { validateDeclaredPluginArtifacts } from './plugin-artifact-validation'
import { hashPluginTree } from './plugin-content-hash'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-content-test-'))
  roots.push(root)
  return root
}

type ManifestOverrides = Omit<Partial<PluginManifest>, 'contributes'> & {
  contributes?: Partial<PluginManifest['contributes']>
}

function manifest(overrides: ManifestOverrides = {}): PluginManifest {
  const { contributes, ...manifestOverrides } = overrides
  return pluginManifestSchema.parse({
    manifestVersion: 1,
    id: 'demo',
    publisher: 'samples',
    name: 'Demo',
    version: '1.0.0',
    engines: { orca: '>=1.0.0' },
    pluginApi: 1,
    capabilities: [],
    ...manifestOverrides,
    contributes
  })
}

afterEach(async () => {
  vi.restoreAllMocks()
  // Release shared Parcel watches before deleting roots they may still own.
  disposeWatcherProcess()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('declared plugin artifacts', () => {
  it('refuses a declared path that differs from the file only by case', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'locales'))
    await writeFile(join(root, 'locales', 'pt-BR.json'), '{}')
    const pluginManifest = manifest({
      contributes: { languagePacks: [{ locale: 'pt-BR', path: 'locales/pt-br.json' }] }
    })

    const result = await validateDeclaredPluginArtifacts(root, pluginManifest)
    expect(result).toMatchObject({ ok: false })
    // Why conditional: only case-insensitive filesystems (APFS, NTFS) resolve the wrong spelling.
    if (existsSync(join(root, 'locales', 'pt-br.json'))) {
      expect(result).toMatchObject({ error: expect.stringContaining('is spelled "pt-BR.json"') })
      await expect(
        validateDeclaredPluginArtifacts(root, pluginManifest, { allowCaseMismatch: true })
      ).resolves.toEqual({ ok: true })
    }
  })
})

describe('plugin navigation parsers', () => {
  const MEMORY_INFO = [1, 4, 0, 0, 0, 0]
  const NEEDS_LIBRARY = [2, 3, 1, 1, 0x61]

  /** A module with the given `dylink.0` entries that exports one function under `exportName`. */
  function wasm(exportName: string, linking: number[]): Uint8Array<ArrayBuffer> {
    const text = (value: string): number[] => [value.length, ...Buffer.from(value)]
    const section = (id: number, body: number[]): number[] => [id, body.length, ...body]
    return new Uint8Array([
      ...Buffer.from('\0asm\x01\0\0\0'),
      ...section(0, [...text('dylink.0'), ...linking]),
      ...section(1, [1, 0x60, 0, 0]),
      ...section(3, [1, 0]),
      ...section(7, [1, ...text(exportName), 0, 0]),
      ...section(10, [1, 2, 0, 0x0b])
    ])
  }

  it('refuses modules that make the tree-sitter loader eval JavaScript or fetch a library', async () => {
    await expect(
      assertPlainTreeSitterParser(wasm('tree_sitter_demo', MEMORY_INFO))
    ).resolves.toBeUndefined()
    await expect(assertPlainTreeSitterParser(wasm('__em_js__run', MEMORY_INFO))).rejects.toThrow(
      'exports "__em_js__run"'
    )
    await expect(assertPlainTreeSitterParser(wasm('__start_em_asm', MEMORY_INFO))).rejects.toThrow(
      'exports "__start_em_asm"'
    )
    // The second hides the library inside the memory entry, whose size the loader ignores.
    for (const linking of [
      [...MEMORY_INFO, ...NEEDS_LIBRARY],
      [1, 9, 0, 0, 0, 0, ...NEEDS_LIBRARY]
    ]) {
      await expect(assertPlainTreeSitterParser(wasm('tree_sitter_demo', linking))).rejects.toThrow(
        'is not a standalone parser'
      )
    }
  })
})

describe('hash-addressed plugin content', () => {
  it('uses unambiguous framing for paths and file contents', async () => {
    const first = await tempRoot()
    const second = await tempRoot()
    await writeFile(join(first, 'a'), Buffer.from('x\0b\0y'))
    await Promise.all([writeFile(join(second, 'a'), 'x'), writeFile(join(second, 'b'), 'y')])

    const [firstHash, secondHash] = await Promise.all([
      hashPluginTree(first),
      hashPluginTree(second)
    ])

    expect(firstHash).toMatchObject({ ok: true })
    expect(secondHash).toMatchObject({ ok: true })
    if (firstHash.ok && secondHash.ok) {
      expect(firstHash.hash).not.toBe(secondHash.hash)
    }
  })
})
