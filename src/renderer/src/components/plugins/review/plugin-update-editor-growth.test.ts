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
  it('keeps the file-opening warning when a selector moves between fields or editors', () => {
    // Why: `.env` as an extension matches `prod.env`, which the file name never did.
    expect(
      review(
        [editor({ extensions: [], filenames: ['.env'] })],
        [editor({ extensions: ['.env'], filenames: [] })]
      ).lines
    ).toEqual(['Opens new file types: .env'])
    expect(review([editor()], [editor({ id: 'renamed' })]).lines).toEqual([FILES_CHANGED])
    expect(review([editor()], [editor({ id: 'renamed', contentKind: 'bytes' })]).lines).toEqual([
      FILES_CHANGED
    ])
  })

  it('fails closed without the installed manifest or an editor id', () => {
    expect(review(null, [editor({ contentKind: 'bytes' })]).lines).toEqual([FILES_CHANGED])
    // Why direct: the manifest schema refuses an editor without an id before main compares it.
    const held = { contributes: { customEditors: [editor()] } }
    // Why unheld selectors: held ones already flag `other`, so only the id guard can flag these.
    const unnamed = {
      contributes: {
        customEditors: [editor({ id: undefined, extensions: ['.grid'], filenames: [] })]
      }
    }
    expect(editorGrowth(held, unnamed)).toMatchObject({ files: ['.grid'], other: true })
  })
})

it('names each hostname an update newly routes, not just that links changed', () => {
  const routed = (linkRoutes: { hostname: string; destination: string }[]): PluginManifest =>
    pluginManifestSchema.parse({
      manifestVersion: 2,
      id: 'routes',
      publisher: 'example',
      name: 'Routes',
      version: '1.0.0',
      execution: 'declarative',
      engines: { orca: '>=1.4.324' },
      capabilities: [],
      contributes: { linkRoutes }
    })
  const held = routed([{ hostname: 'docs.example.com', destination: 'orca-browser' }])
  const asked = routed([
    { hostname: 'docs.example.com', destination: 'orca-browser' },
    { hostname: '*.example.com', destination: 'orca-browser' },
    { hostname: 'sso.example.com', destination: 'system-browser' }
  ])

  const accessGrowth = pluginUpdateAccessGrowth(held, asked)
  expect(updateChanges({ manifest: asked, accessGrowth }, t, held).warnings).toEqual([
    "Opens links to *.example.com in Orca's built-in browser",
    'Opens links to sso.example.com in your system browser'
  ])
})
