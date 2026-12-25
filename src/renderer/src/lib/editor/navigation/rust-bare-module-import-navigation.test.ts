import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { findRustLocalSymbolImport } from './language-import-resolvers'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'

function createHost(files: Record<string, string>): DefinitionSearchHost {
  return {
    searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
    readFile: async (p) => (files[p] ? { content: files[p] } : null),
    pathsExist: async (paths) => paths.map((p) => p in files)
  }
}

describe('Rust bare `use module::Item` imports', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('reads a crate-root module import that omits the `crate::` prefix', () => {
    const match = findRustLocalSymbolImport(
      'mod pty_session;\nuse pty_session::{DataCallback, HostEvent};\n',
      'native/host/src/main.rs',
      'DataCallback'
    )
    expect(match?.importedName).toBe('DataCallback')
    expect(match?.candidates).toContain('native/host/src/pty_session.rs')

    const moduleMatch = findRustLocalSymbolImport(
      'mod pty_session;\nuse pty_session as pty;\n',
      'native/host/src/main.rs',
      'pty'
    )
    expect(moduleMatch?.isModuleTarget).toBe(true)
    expect(moduleMatch?.candidates[0]).toBe('native/host/src/pty_session.rs')
  })

  it.each([
    ['use serde::Serialize;', 'Serialize'],
    ['use std::collections::HashMap;', 'HashMap'],
    ['use serde::{Deserialize, Serialize};', 'Serialize'],
    ['use serde::{self};', 'serde'],
    ['use serde as codec;', 'codec']
  ])('gives no local candidates for the undeclared root in %s', (statement, symbolName) => {
    expect(
      findRustLocalSymbolImport(`mod other;\n${statement}\n`, 'src/main.rs', symbolName)
    ).toBeNull()
  })

  it('resolves Go to Definition and Hover through a bare module import', async () => {
    const files: Record<string, string> = {
      '/repo/native/host/src/main.rs': [
        'mod pty_session;',
        '',
        'use pty_session::{DataCallback, HostEvent};',
        '',
        'fn run(callback: DataCallback) {',
        '  let _ = callback;',
        '}',
        ''
      ].join('\n'),
      '/repo/native/host/src/pty_session.rs': [
        '/// Delivers PTY output to the host.',
        'pub struct DataCallback;',
        'pub struct HostEvent;',
        ''
      ].join('\n')
    }
    const host = createHost(files)
    const sourceText = files['/repo/native/host/src/main.rs']
    const lineText = 'fn run(callback: DataCallback) {'

    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/native/host/src/main.rs',
        relativePath: 'native/host/src/main.rs',
        languageId: 'rust',
        sourceText,
        lineText,
        lineNumber: 5,
        column: lineText.indexOf('DataCallback') + 1,
        symbolName: 'DataCallback',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(targets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'native/host/src/pty_session.rs:2'
    ])

    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/native/host/src/main.rs',
        relativePath: 'native/host/src/main.rs',
        languageId: 'rust',
        sourceText,
        lineText,
        lineNumber: 5,
        column: lineText.indexOf('DataCallback') + 1,
        symbolName: 'DataCallback'
      },
      host,
      () => 'rust'
    )
    expect(hover?.signature).toBe('pub struct DataCallback;')
    expect(hover?.docComment).toBe('Delivers PTY output to the host.')
    expect(hover?.locationLabel).toBe('native/host/src/pty_session.rs:2')
  })

  it('resolves a bare child-module import from a non-root module file', async () => {
    const files: Record<string, string> = {
      '/repo/src/a.rs': ['mod helper;', '', 'use helper::Thing;', '', 'fn f(_: Thing) {}', ''].join(
        '\n'
      ),
      '/repo/src/a/helper.rs': 'pub struct Thing;\n'
    }
    const host = createHost(files)
    const sourceText = files['/repo/src/a.rs']
    const lineText = 'fn f(_: Thing) {}'

    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/a.rs',
        relativePath: 'src/a.rs',
        languageId: 'rust',
        sourceText,
        lineText,
        lineNumber: 5,
        column: lineText.indexOf('Thing') + 1,
        symbolName: 'Thing',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(targets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/a/helper.rs:1'])
  })
})
