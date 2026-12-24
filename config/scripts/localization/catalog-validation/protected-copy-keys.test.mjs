import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  collectProtectedCopyKeys,
  findPinViolations,
  PINNED_PROTECTED_COPY,
  protectedCopyMarker
} from './protected-copy-keys.mjs'

const root = path.join(path.sep, 'repo')
const pin = PINNED_PROTECTED_COPY[0]
const generated = { keys: pin.keys, prefixes: [] }

describe('protected copy pins', () => {
  it('fails when a pinned file is missing instead of scanning it as empty', () => {
    const sources = new Map(pin.files.slice(1).map((file) => [path.join(root, file), '']))

    expect(findPinViolations(sources, new Set(pin.keys), generated, root)).toEqual([
      `pinned file ${pin.files[0]} not found; update its path in PINNED_PROTECTED_COPY`
    ])
  })
})

describe('protected copy pragma scope', () => {
  function protectedKeys(marker) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'protected-copy-'))
    try {
      const marked = path.join(dir, 'Marked.tsx')
      const sibling = path.join(dir, 'sibling.ts')
      const sources = new Map([
        [marked, `${marker}\nimport { label } from './sibling'\nt('marked.title')\n`],
        [sibling, "export const label = t('sibling.label')\n"]
      ])
      for (const [file, text] of sources) {
        writeFileSync(file, text)
      }
      const english = new Set(['marked', 'marked.title', 'sibling', 'sibling.label'])
      return collectProtectedCopyKeys(sources, english).keys
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it.each([
    ['// @protected-copy', ['marked.title', 'sibling.label']],
    ['// @protected-copy: reason', ['marked.title', 'sibling.label']],
    ['// @protected-copy scope=file', ['marked.title']],
    ['// @protected-copy scope=file\n// Why: reason', ['marked.title']],
    // A reason after `scope=file` makes it a plain pragma that also protects siblings.
    ['// @protected-copy scope=file: reason', ['marked.title', 'sibling.label']],
    ['/** @protected-copy */', []]
  ])('%j protects %j', (marker, keys) => {
    expect(protectedKeys(marker)).toEqual(keys)
  })
})

describe('plugin trust copy files', () => {
  const plugins = path.join('src', 'renderer', 'src', 'components', 'plugins')
  const read = (file) => readFileSync(path.join(plugins, file), 'utf8')

  it.each([
    'presentation/plugin-capability-presentation.ts',
    'presentation/plugin-consent-copy.ts',
    'presentation/plugin-error-presentation.ts',
    'presentation/plugin-git-install-presentation.ts',
    'presentation/plugin-status-presentation.ts',
    'presentation/plugin-custom-editor-takeover.ts'
  ])('%s protects its copy and its sibling copy modules', (file) => {
    const source = read(file)
    expect(source.split('\n')[0]).toMatch(/^\/\/ @protected-copy: /)
    expect(protectedCopyMarker(source)).toBeTruthy()
  })

  it.each([
    'page/PluginAuthor.tsx',
    'list/PluginChips.tsx',
    'state/use-plugin-install-action.ts',
    'page/PluginContributionActionEvents.tsx',
    'catalog/PluginCardAction.tsx',
    'page/PluginPageAction.tsx',
    'page/PluginContributionActionLanguage.tsx',
    'state/plugin-theme-apply.ts',
    'state/plugin-try-action.ts'
  ])('%s protects only its own copy', (file) => {
    const [pragma, reason] = read(file).split('\n')
    expect(pragma).toBe('// @protected-copy scope=file')
    expect(reason).toMatch(/^\/\/ Why: /)
  })
})
