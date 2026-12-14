import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearComposerPsr4Cache } from './language-import-resolvers'
import { clearJavaSiblingDirCache } from './package-sibling-resolver'
import { findPythonAbsoluteSymbolImport } from './polyglot-import-resolvers'
import {
  clearPythonWorkspaceRootsCache,
  parseUvWorkspaceMemberGlobs,
  resolvePythonWorkspaceImportRoots
} from './python-workspace-roots'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'

describe('Python uv-workspace src-root import resolution (zero ripgrep)', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
    clearJavaSiblingDirCache()
    clearPythonWorkspaceRootsCache()
  })

  it('parses [tool.uv.workspace] members globs', () => {
    const pyproject = [
      '[project]',
      'name = "repo"',
      '',
      '[tool.uv.workspace]',
      'members = ["libs/*", "services/*"]',
      ''
    ].join('\n')
    expect(parseUvWorkspaceMemberGlobs(pyproject)).toEqual(['libs/*', 'services/*'])
    expect(parseUvWorkspaceMemberGlobs(['[project]', 'name = "repo"', ''].join('\n'))).toEqual([])
    expect(
      parseUvWorkspaceMemberGlobs(
        ['[tool.uv.workspace]', 'members = ["libs/*"]', '', '[tool.other]', 'x = 1', ''].join('\n')
      )
    ).toEqual(['libs/*'])
  })

  it('maps member globs to existing per-member src roots, skipping globs with no match', async () => {
    const dirs: Record<string, string[]> = {
      '/repo/libs': ['acme-auth', 'empty-lib'],
      '/repo/services': ['billing'],
      '/repo/libs/empty-lib': []
    }
    const listDir = async (p: string) =>
      (dirs[p] ?? []).map((name) => ({ name, isDirectory: true }))
    const roots = await resolvePythonWorkspaceImportRoots(
      ['libs/*', 'services/*', 'apps/one'],
      '/repo',
      listDir
    )
    expect(roots).toEqual([
      'libs/acme-auth/src',
      'libs/empty-lib/src',
      'services/billing/src',
      'apps/one/src'
    ])
  })

  it('resolves monorepo absolute imports through per-member src roots without ripgrep', async () => {
    const files: Record<string, string> = {
      '/repo/pyproject.toml': [
        '[project]',
        'name = "repo"',
        '',
        '[tool.uv.workspace]',
        'members = ["libs/*", "services/*"]',
        ''
      ].join('\n'),
      '/repo/libs/acme-auth/src/acme/auth/models.py': 'class SessionModel:\n    token: str\n',
      '/repo/services/billing/src/billing/app/users.py': 'def load_users():\n    return []\n'
    }
    const dirs: Record<string, string[]> = {
      '/repo/libs': ['acme-auth'],
      '/repo/services': ['billing'],
      '/repo/libs/acme-auth/src/acme/auth': ['models.py'],
      '/repo/services/billing/src/billing/app': ['users.py']
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: async (p) => (dirs[p] ?? []).map((name) => ({ name, isDirectory: true }))
    }

    // Cross-member namespace package: `models` resolves through `libs/acme-auth/src`.
    const sessionFile = {
      worktreePath: '/repo',
      filePath: '/repo/services/billing/src/billing/app/handlers/session.py',
      relativePath: 'services/billing/src/billing/app/handlers/session.py',
      languageId: 'python' as const,
      sourceText: 'from acme.auth import models\nmodels.SessionModel\n',
      lineText: 'models.SessionModel',
      lineNumber: 2,
      column: 8,
      symbolName: 'models',
      disableWorkspaceSearch: true
    }
    const nsTargets = await resolveSymbolDefinitions(sessionFile, host)
    expect(nsTargets.map((t) => t.relativePath)).toEqual(['libs/acme-auth/src/acme/auth/models.py'])

    // Plain member package: `users` resolves through `services/billing/src`.
    const usersTargets = await resolveSymbolDefinitions(
      {
        ...sessionFile,
        sourceText: 'from billing.app import users\nusers.load_users()\n',
        lineText: 'users.load_users()',
        symbolName: 'users'
      },
      host
    )
    expect(usersTargets.map((t) => t.relativePath)).toEqual([
      'services/billing/src/billing/app/users.py'
    ])
    expect(searchFiles).not.toHaveBeenCalled()
  })

  it('parses members with TOML comments, multiline arrays and quoted entries', () => {
    const pyproject = [
      '[project]',
      'name = "repo" # metadata',
      '',
      '[tool.uv.workspace] # uv members',
      'members = [',
      '  "libs/*", # shared libraries',
      "  'services/*',",
      '  "libs/*-pkg"',
      ']',
      '',
      '[tool.other]',
      'x = 1',
      ''
    ].join('\n')
    expect(parseUvWorkspaceMemberGlobs(pyproject)).toEqual(['libs/*', 'services/*', 'libs/*-pkg'])
  })

  it('matches the whole star component so libs/*-pkg does not take auth-pkg for auth', async () => {
    const dirs: Record<string, string[]> = {
      '/repo/libs': ['auth-pkg', 'other'],
      '/repo/libs/auth-pkg': [],
      '/repo/libs/other': []
    }
    const listDir = async (p: string) =>
      (dirs[p] ?? []).map((name) => ({ name, isDirectory: true }))
    const roots = await resolvePythonWorkspaceImportRoots(['libs/*-pkg'], '/repo', listDir)
    expect(roots).toEqual(['libs/auth-pkg/src'])
  })

  it('keeps the plain src/ candidates inside the passive probe limit with many workspace roots', () => {
    const roots = Array.from({ length: 7 }, (_, i) => `libs/member-${i}/src`)
    const match = findPythonAbsoluteSymbolImport('from billing.app import users\n', 'users', roots)
    expect(match?.candidates.slice(2, 4)).toEqual([
      'src/billing/app/__init__.py',
      'src/billing/app.py'
    ])
    expect(match?.candidates).toContain('src/billing/app/__init__.py')
  })

  it('builds workspace-rooted module and submodule candidates without duplicating the plain src prefix', () => {
    const match = findPythonAbsoluteSymbolImport('from billing.app import users\n', 'users', [
      'libs/acme-auth/src'
    ])
    expect(match?.candidates).toContain('billing/app/__init__.py')
    expect(match?.candidates).toContain('libs/acme-auth/src/billing/app/__init__.py')
    expect(match?.candidates).toContain('src/billing/app/__init__.py')
    expect(match?.pythonSubmoduleCandidates).toContain('libs/acme-auth/src/billing/app/users.py')
    const seen = new Set(match?.candidates ?? [])
    expect(seen.size).toBe(match?.candidates.length)
  })
})
