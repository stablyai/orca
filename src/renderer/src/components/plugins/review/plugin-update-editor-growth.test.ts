import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import {
  pluginUpdateAccessGrowth,
  pluginUpdateGrowsAccess
} from '../../../../../shared/plugins/approval/plugin-update-access-growth'
import {
  pluginManifestSchema,
  type PluginManifest
} from '../../../../../shared/plugins/manifest/plugin-manifest'
import { updateChanges } from './PluginUpdateCandidate'
import { editorGrowth } from './plugin-update-editor-growth'

const t: Translate = (_key, fallback, options) =>
  fallback.replace('{{value0}}', String(options?.value0 ?? ''))

type Editor = {
  id?: string
  extensions?: string[]
  filenames?: string[]
  priority?: 'default' | 'option'
  contentKind?: 'text' | 'bytes'
}

const FILES_CHANGED = 'Changes which files it opens'
const RAW_BYTES = 'Can now read and change non-text files it opens, such as images'
const CONTENT_KIND = 'Now handles the files it opens differently'

const editor = (extra: Editor = {}): Editor => ({
  id: 'sheet',
  extensions: ['.sheet'],
  filenames: ['Sheetfile'],
  ...extra
})

const manifest = (editors: Editor[]): PluginManifest =>
  pluginManifestSchema.parse({
    manifestVersion: 2,
    id: 'sheets',
    publisher: 'example',
    name: 'Sheets',
    version: '1.0.0',
    execution: 'sandboxed-ui',
    description: 'Edit sheets.',
    license: 'MIT',
    engines: { orca: '>=1.4.248' },
    capabilities: [],
    contributes: {
      customEditors: editors.map((reach) => ({
        title: 'Sheet',
        entry: 'editor/index.html',
        ...reach
      }))
    }
  })

/** The review lines for an update, with growth computed by main's real comparison. */
function review(
  installed: Editor[] | null,
  next: Editor[]
): { needsApproval: boolean; lines: string[] } {
  const held = installed ? manifest(installed) : null
  const asked = manifest(next)
  const accessGrowth = pluginUpdateAccessGrowth(held ?? manifest([]), asked)
  return {
    needsApproval: pluginUpdateGrowsAccess(accessGrowth),
    lines: updateChanges({ manifest: asked, accessGrowth }, t, held).warnings
  }
}

describe('custom editor lines in the plugin update review', () => {
  it('names a content-kind-only change without claiming new files', () => {
    expect(review([editor()], [editor({ contentKind: 'bytes' })])).toEqual({
      needsApproval: true,
      lines: [RAW_BYTES]
    })
    expect(review([editor({ contentKind: 'bytes' })], [editor({ contentKind: 'text' })])).toEqual({
      needsApproval: true,
      lines: [CONTENT_KIND]
    })
  })

  it('reads a missing content kind as text, like main', () => {
    expect(review([editor()], [editor({ contentKind: 'text' })])).toEqual({
      needsApproval: false,
      lines: []
    })
    expect(review([editor({ contentKind: 'bytes' })], [editor()]).lines).toEqual([CONTENT_KIND])
  })

  it('names new extensions and file names', () => {
    expect(review([editor()], [editor({ extensions: ['.sheet', '.grid'] })]).lines).toEqual([
      'Opens new file types: .grid'
    ])
    expect(review([editor()], [editor({ filenames: ['Sheetfile', 'Gridfile'] })]).lines).toEqual([
      'Opens new file types: Gridfile'
    ])
  })

  it('names every part of a mixed change', () => {
    expect(
      review(
        [editor({ priority: 'option' })],
        [editor({ extensions: ['.sheet', '.grid'], contentKind: 'bytes' })]
      ).lines
    ).toEqual([
      'Opens new file types: .grid',
      'Becomes the default editor for .sheet, Sheetfile',
      RAW_BYTES
    ])
  })

  it('asks nothing for an unchanged or narrowed editor', () => {
    expect(review([editor()], [editor()])).toEqual({ needsApproval: false, lines: [] })
    expect(review([editor()], [editor({ filenames: [] })])).toEqual({
      needsApproval: false,
      lines: []
    })
    expect(review([editor(), editor({ id: 'grid', extensions: ['.grid'] })], [editor()])).toEqual({
      needsApproval: false,
      lines: []
    })
  })

  it('names the files of an added editor', () => {
    expect(
      review([editor()], [editor(), editor({ id: 'grid', extensions: ['.grid'], filenames: [] })])
        .lines
    ).toEqual(['Opens new file types: .grid'])
  })

  it('keeps the file-opening warning when a selector moves between fields or editors', () => {
    // Why: `.env` as an extension matches `prod.env`, which the file name never did.
    expect(
      review(
        [editor({ extensions: [], filenames: ['.env'] })],
        [editor({ extensions: ['.env'], filenames: [] })]
      ).lines
    ).toEqual(['Opens new file types: .env'])
    expect(review([editor()], [editor({ id: 'renamed' })]).lines).toEqual([FILES_CHANGED])
  })

  it('names raw bytes when a bytes editor takes files a text editor opened', () => {
    expect(review([editor()], [editor({ id: 'renamed', contentKind: 'bytes' })]).lines).toEqual([
      RAW_BYTES,
      FILES_CHANGED
    ])
    // Why same id: the editor kept its kind, but now reaches files only a text editor opened.
    const raw = editor({ id: 'raw', extensions: ['.raw'], filenames: [], contentKind: 'bytes' })
    const grid = editor({ id: 'grid', extensions: ['.grid'], filenames: [] })
    expect(review([raw, grid], [{ ...raw, extensions: ['.raw', '.grid'] }, grid]).lines).toEqual([
      RAW_BYTES,
      FILES_CHANGED
    ])
  })

  it('matches text holders across case and alongside bytes holders', () => {
    const raw = editor({ id: 'raw', extensions: ['.Grid'], filenames: [], contentKind: 'bytes' })
    const grid = editor({ id: 'grid', extensions: ['.GRID'], filenames: [] })
    const taker = editor({
      id: 'taker',
      extensions: ['.grid'],
      filenames: [],
      contentKind: 'bytes'
    })
    expect(review([raw, grid], [raw, grid, taker]).lines).toEqual([RAW_BYTES, FILES_CHANGED])
    // Why silent: only bytes editors opened these files, so none reach the editor in a new form.
    expect(review([raw], [raw, taker]).lines).toEqual([FILES_CHANGED])
  })

  it('fails closed without the installed manifest or an editor id', () => {
    expect(review(null, [editor()]).lines).toEqual([FILES_CHANGED])
    expect(review(null, [editor({ contentKind: 'bytes' })]).lines).toEqual([
      RAW_BYTES,
      FILES_CHANGED
    ])
    expect(
      review(null, [
        editor({ contentKind: 'bytes' }),
        editor({ id: 'grid', extensions: ['.grid'], filenames: [], contentKind: 'bytes' })
      ]).lines
    ).toEqual([RAW_BYTES, FILES_CHANGED])
    // Why direct: the manifest schema refuses an editor without an id before main compares it.
    const held = { contributes: { customEditors: [editor()] } }
    // Why unheld selectors: held ones already flag `other`, so only the id guard can flag these.
    const unnamed = {
      contributes: {
        customEditors: [editor({ id: undefined, extensions: ['.grid'], filenames: [] })]
      }
    }
    expect(editorGrowth(held, unnamed)).toMatchObject({ files: ['.grid'], other: true })
    const unnamedBytes = {
      contributes: { customEditors: [editor({ id: undefined, contentKind: 'bytes' })] }
    }
    expect(editorGrowth(held, unnamedBytes)).toMatchObject({ contentKinds: ['bytes'], other: true })
  })
})
