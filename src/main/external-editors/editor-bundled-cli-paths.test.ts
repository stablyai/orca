import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { getRemoteSshEditorKind } from '../../shared/editor/launch/remote-ssh-editor-launcher'
import { findBundledEditorCli } from './editor-bundled-cli-paths'

describe('bundled Zed CLI fallback', () => {
  it('finds every macOS Zed channel bundle and keeps it a Zed remote-SSH launcher', () => {
    for (const root of ['/Applications', `${homedir()}/Applications`]) {
      for (const app of ['Zed.app', 'Zed Preview.app', 'Zed Nightly.app']) {
        const bundleCli = `${root}/${app}/Contents/MacOS/cli`
        const found = findBundledEditorCli('zed', 'darwin', (path) => path === bundleCli)

        expect(found).toBe(bundleCli)
        expect(getRemoteSshEditorKind(bundleCli)).toBe('zed')
      }
    }
    expect(findBundledEditorCli('zed', 'linux', () => true)).toBeNull()
  })
})

describe('bundled Cursor CLI fallback', () => {
  it('finds Cursor.app and Grok Build.app macOS CLI shims as Cursor remote-SSH launchers', () => {
    for (const root of ['/Applications', `${homedir()}/Applications`]) {
      for (const app of ['Cursor.app', 'Grok Build.app']) {
        const bundleCli = `${root}/${app}/Contents/Resources/app/bin/cursor`
        const found = findBundledEditorCli('cursor', 'darwin', (path) => path === bundleCli)

        expect(found).toBe(bundleCli)
        expect(getRemoteSshEditorKind(bundleCli)).toBe('vscode-remote')
      }
    }
    // Prefer the legacy Cursor.app layout when both exist.
    expect(
      findBundledEditorCli(
        'cursor',
        'darwin',
        (path) =>
          path.endsWith('/Cursor.app/Contents/Resources/app/bin/cursor') ||
          path.endsWith('/Grok Build.app/Contents/Resources/app/bin/cursor')
      )
    ).toBe('/Applications/Cursor.app/Contents/Resources/app/bin/cursor')
    expect(findBundledEditorCli('cursor', 'linux', () => true)).toBeNull()
  })
})
