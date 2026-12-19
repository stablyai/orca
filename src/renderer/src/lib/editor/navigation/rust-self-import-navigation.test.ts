import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { listDirOf } from './navigation-host.test-fixture'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

describe('Rust grouped {self} imports', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('resolves Rust grouped self and self-as-alias imports', async () => {
    const files: Record<string, string> = {
      '/repo/crates/core/src/lib.rs': `pub mod net;\npub mod status;\n`,
      '/repo/crates/core/src/net/mod.rs': `pub mod frame;\n`,
      '/repo/crates/core/src/net/frame.rs': [
        '/// Parses a binary frame.',
        'pub fn parse_frame(buf: &[u8]) -> usize { buf.len() }',
        ''
      ].join('\n'),
      '/repo/crates/core/src/status.rs': `/// Lifecycle status.\npub enum Status { Active, Idle }\n`
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: listDirOf(files)
    }

    const unaliasedSource = [
      'use crate::net::frame::{self, parse_frame};',
      'fn run() { frame::parse_frame(&[]); }',
      ''
    ].join('\n')
    const unaliasedTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/crates/core/src/client/mod.rs',
        relativePath: 'crates/core/src/client/mod.rs',
        languageId: 'rust',
        sourceText: unaliasedSource,
        lineText: `fn run() { frame::parse_frame(&[]); }`,
        lineNumber: 2,
        column: 12,
        symbolName: 'frame',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(unaliasedTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'crates/core/src/net/frame.rs:1'
    ])

    const aliasedSource = [
      'use crate::net::frame::{self as frame_mod, parse_frame};',
      'fn run() { frame_mod::parse_frame(&[]); }',
      ''
    ].join('\n')
    const aliasedTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/crates/core/src/client/mod.rs',
        relativePath: 'crates/core/src/client/mod.rs',
        languageId: 'rust',
        sourceText: aliasedSource,
        lineText: `fn run() { frame_mod::parse_frame(&[]); }`,
        lineNumber: 2,
        column: 12,
        symbolName: 'frame_mod',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(aliasedTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'crates/core/src/net/frame.rs:1'
    ])

    const enumSource = [
      'use crate::status::Status::{self, Active};',
      'fn current() -> Status { Active }',
      ''
    ].join('\n')
    const enumHover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/crates/core/src/client/mod.rs',
        relativePath: 'crates/core/src/client/mod.rs',
        languageId: 'rust',
        sourceText: enumSource,
        lineText: `fn current() -> Status { Active }`,
        lineNumber: 2,
        column: 17,
        symbolName: 'Status'
      },
      host,
      () => 'rust'
    )
    expect(enumHover?.signature).toBe('pub enum Status { Active, Idle }')
    expect(enumHover?.locationLabel).toBe('crates/core/src/status.rs:2')

    const moduleHover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/crates/core/src/client/mod.rs',
        relativePath: 'crates/core/src/client/mod.rs',
        languageId: 'rust',
        sourceText: unaliasedSource,
        lineText: `fn run() { frame::parse_frame(&[]); }`,
        lineNumber: 2,
        column: 12,
        symbolName: 'frame'
      },
      host,
      () => 'rust'
    )
    expect(moduleHover).toBeNull()
    expect(searchFiles).not.toHaveBeenCalled()
  })

  it('lands on a Rust {self} module file without reading it, even past the parse limit or with a same-named item', async () => {
    const files: Record<string, string> = {
      '/repo/src/lib.rs': `pub mod net;\n`,
      '/repo/src/net.rs': `pub mod frame;\npub fn frame() {}\n`,
      '/repo/src/net/frame.rs': `pub fn frame() {}\n${'// padding\n'.repeat(MAX_PARSE_BYTES / 10)}`
    }
    const readFile = vi.fn(async (p: string) => (files[p] ? { content: files[p] } : null))
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      readFile,
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: listDirOf(files)
    }
    const sourceText = ['use crate::net::frame::{self};', 'fn run() { frame::frame(); }', ''].join(
      '\n'
    )

    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/client.rs',
        relativePath: 'src/client.rs',
        languageId: 'rust',
        sourceText,
        lineText: 'fn run() { frame::frame(); }',
        lineNumber: 2,
        column: 12,
        symbolName: 'frame',
        disableWorkspaceSearch: true
      },
      host
    )

    expect(targets).toEqual([
      expect.objectContaining({ relativePath: 'src/net/frame.rs', line: 1, isModule: true })
    ])
    expect(readFile).not.toHaveBeenCalledWith('/repo/src/net/frame.rs')
    expect(readFile).not.toHaveBeenCalledWith('/repo/src/net.rs')
  })

  it('does not take a case-insensitive alias of a Rust {self} module file for the module', async () => {
    const files: Record<string, string> = {
      '/repo/src/main.rs': `mod ast;\n`,
      '/repo/src/ast/mod.rs': `pub mod expr;\npub use expr::Expr;\n`,
      '/repo/src/ast/expr.rs': `// Expression tree.\n\npub enum Expr { Binary }\n`
    }
    const onDisk = (p: string): string | undefined =>
      Object.keys(files).find((filePath) => filePath.toLowerCase() === p.toLowerCase())
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({
        files: [
          {
            filePath: '/repo/src/ast/expr.rs',
            relativePath: 'src/ast/expr.rs',
            matches: [
              { line: 3, column: 10, matchLength: 4, lineContent: 'pub enum Expr { Binary }' }
            ]
          }
        ],
        totalMatches: 1,
        truncated: false
      }),
      readFile: async (p) => {
        const filePath = onDisk(p)
        return filePath ? { content: files[filePath] } : null
      },
      pathsExist: async (paths) => paths.map((p) => onDisk(p) !== undefined),
      listDir: listDirOf(files)
    }
    const resolveAt = (
      sourceText: string,
      lineText: string,
      symbolName: string,
      disableWorkspaceSearch: boolean
    ) =>
      resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: '/repo/src/main.rs',
          relativePath: 'src/main.rs',
          languageId: 'rust',
          sourceText,
          lineText,
          lineNumber: 2,
          column: lineText.indexOf(symbolName) + 1,
          symbolName,
          disableWorkspaceSearch
        },
        host
      )
    const enumSource = 'use crate::ast::Expr::{self, Binary};\nfn eval(e: Expr) {}\n'

    expect(await resolveAt(enumSource, 'fn eval(e: Expr) {}', 'Expr', true)).toEqual([])
    const enumTargets = await resolveAt(enumSource, 'fn eval(e: Expr) {}', 'Expr', false)
    expect(enumTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/ast/expr.rs:3'])
    expect(enumTargets[0].isModule).toBeUndefined()

    const moduleTargets = await resolveAt(
      'use crate::ast::expr::{self};\nfn eval() { expr::run(); }\n',
      'fn eval() { expr::run(); }',
      'expr',
      true
    )
    expect(moduleTargets).toEqual([
      expect.objectContaining({ relativePath: 'src/ast/expr.rs', line: 1, isModule: true })
    ])
  })

  it('prefers a same-named function import over a Rust {self} module import', async () => {
    const files: Record<string, string> = {
      '/repo/src/lib.rs': `pub mod net;\npub mod parse;\npub mod util;\n`,
      '/repo/src/parse.rs': `// Parser.\n\npub fn parse(x: u8) -> u8 { x }\n`,
      '/repo/src/net/frame.rs': `pub struct Frame;\n`,
      '/repo/src/util.rs': `// Helpers.\npub fn frame() {}\n`
    }
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: listDirOf(files)
    }
    const resolveAt = (sourceText: string, lineText: string, symbolName: string) =>
      resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: '/repo/src/client.rs',
          relativePath: 'src/client.rs',
          languageId: 'rust',
          sourceText,
          lineText,
          lineNumber: sourceText.split('\n').indexOf(lineText) + 1,
          column: lineText.indexOf(symbolName) + 1,
          symbolName,
          disableWorkspaceSearch: true
        },
        host
      )

    const groupedTargets = await resolveAt(
      'use crate::parse::{self, parse};\nfn run(x: u8) -> u8 { parse(x) }\n',
      'fn run(x: u8) -> u8 { parse(x) }',
      'parse'
    )
    expect(groupedTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/parse.rs:3'])
    expect(groupedTargets[0].isModule).toBeUndefined()

    const separateLineTargets = await resolveAt(
      'use crate::net::frame::{self};\nuse crate::util::frame;\nfn run() { frame(); }\n',
      'fn run() { frame(); }',
      'frame'
    )
    expect(separateLineTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/util.rs:2'])
    expect(separateLineTargets[0].isModule).toBeUndefined()
  })
})

describe('Rust nested use groups', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('resolves items, aliases, and self inside rustfmt-style nested use groups', async () => {
    const files: Record<string, string> = {
      '/repo/src/lib.rs': `pub mod net;\npub mod util;\n`,
      '/repo/src/net/mod.rs': `pub mod frame;\npub struct Conn;\npub struct Frame;\n`,
      '/repo/src/net/frame.rs': `pub struct Frame;\npub fn parse(buf: &[u8]) -> usize { buf.len() }\n`,
      '/repo/src/util.rs': `pub fn helper() {}\n`
    }
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: listDirOf(files)
    }
    const sourceText = [
      'use crate::{',
      '    net::{frame::{self, parse as parse_frame, Frame}, Conn},',
      '    util::helper,',
      '};',
      'fn run(_: Frame, _: Conn) { parse_frame(&[]); helper(); frame::parse(&[]); }',
      ''
    ].join('\n')
    const resolve = async (symbolName: string, text = sourceText): Promise<string[]> => {
      const lines = text.split('\n')
      const usageLine = lines.findIndex((line) => line.startsWith('fn run'))
      const targets = await resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: '/repo/src/client.rs',
          relativePath: 'src/client.rs',
          languageId: 'rust',
          sourceText: text,
          lineText: lines[usageLine],
          lineNumber: usageLine + 1,
          column: 1,
          symbolName,
          disableWorkspaceSearch: true
        },
        host
      )
      return targets.map((t) => `${t.relativePath}:${t.line}`)
    }

    expect(await resolve('Frame')).toEqual(['src/net/frame.rs:1'])
    expect(await resolve('parse_frame')).toEqual(['src/net/frame.rs:2'])
    expect(await resolve('Conn')).toEqual(['src/net/mod.rs:2'])
    expect(await resolve('helper')).toEqual(['src/util.rs:1'])
    expect(await resolve('frame')).toEqual(['src/net/frame.rs:1'])

    const usage = 'fn run(_: Frame, _: Conn) {}\n'
    const commentedBraceSources = [
      `use crate::net::{\n    // Constructed with Frame { ...\n    Frame,\n    Conn,\n};\n${usage}`,
      `use crate::net::{Frame, // the { frame\n    Conn};\n${usage}`
    ]
    for (const text of commentedBraceSources) {
      expect(await resolve('Conn', text)).toEqual(['src/net/mod.rs:2'])
      expect(await resolve('Frame', text)).toEqual(['src/net/mod.rs:3'])
    }
  })
})

describe('Rust use imports read from the syntax tree', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  const files: Record<string, string> = {
    '/repo/src/old.rs': `pub struct Config { pub old: bool }\n`,
    '/repo/src/new.rs': `pub struct Config { pub new: bool }\n`,
    '/repo/src/rt.rs': `pub struct Handle;\n`
  }
  const host: DefinitionSearchHost = {
    searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
    readFile: async (p) => (files[p] ? { content: files[p] } : null),
    pathsExist: async (paths) => paths.map((p) => p in files),
    listDir: listDirOf(files)
  }
  const resolve = async (
    lines: string[],
    cursorLine: string,
    symbolName = 'Config'
  ): Promise<string[]> => {
    const lineIndex = lines.indexOf(cursorLine)
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/client.rs',
        relativePath: 'src/client.rs',
        languageId: 'rust',
        sourceText: lines.join('\n'),
        lineText: cursorLine,
        lineNumber: lineIndex + 1,
        column: cursorLine.indexOf(symbolName) + 1,
        symbolName,
        disableWorkspaceSearch: true
      },
      host
    )
    return targets.map((t) => `${t.relativePath}:${t.line}`)
  }
  const usage = 'fn run() -> Config { Config { new: true } }'
  const liveUse = 'use crate::new::Config;'

  it('ignores a use inside a block comment', async () => {
    const lines = ['/*', 'use crate::old::Config;', '*/', liveUse, usage, '']
    expect(await resolve(lines, usage)).toEqual(['src/new.rs:1'])
  })

  it('ignores a use inside nested block comments', async () => {
    const lines = ['/* outer', '/* inner */', 'use crate::old::Config;', '*/', liveUse, usage, '']
    expect(await resolve(lines, usage)).toEqual(['src/new.rs:1'])
  })

  it('ignores a block-commented use above the live use when the cursor is on the live use', async () => {
    const lines = ['/*', 'use crate::old::Config;', '*/', liveUse, usage, '']
    expect(await resolve(lines, liveUse)).toEqual(['src/new.rs:1'])
  })

  it('reads uses inside macro invocations', async () => {
    const callLine = 'fn run(_: Handle) {}'
    const lines = ['cfg_rt! {', '    pub use crate::rt::Handle;', '}', callLine, '']
    expect(await resolve(lines, callLine, 'Handle')).toEqual(['src/rt.rs:1'])
  })

  it('reads uses inside a macro_rules! body', async () => {
    const lines = [
      'macro_rules! make_config {',
      '    () => {',
      `        ${liveUse}`,
      '    };',
      '}',
      usage,
      ''
    ]
    expect(await resolve(lines, usage)).toEqual(['src/new.rs:1'])
  })
})
