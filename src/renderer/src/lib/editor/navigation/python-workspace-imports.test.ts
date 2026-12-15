import { beforeEach, describe, expect, it, vi } from 'vitest'
import { findLanguageImportMatch } from './language-import-match'
import { listDirOf } from './navigation-host.test-fixture'
import {
  clearPythonImportRootsCache,
  parsePyprojectWorkspaceMembers
} from './python-workspace-roots'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions
} from './symbol-definition-resolver'
import type { DefinitionSearchHost } from './symbol-definition-resolver'

function hostOf(files: Record<string, string>): DefinitionSearchHost {
  return {
    searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
    readFile: async (p) => (p in files ? { content: files[p]! } : null),
    pathsExist: async (paths) => paths.map((p) => p in files),
    listDir: listDirOf(files)
  }
}

async function definitionAt(
  files: Record<string, string>,
  relativePath: string,
  sourceText: string,
  symbolName: string,
  column = 1
) {
  return resolveSymbolDefinitions(
    {
      worktreePath: '/repo',
      filePath: `/repo/${relativePath}`,
      relativePath,
      languageId: 'python',
      sourceText,
      lineText: sourceText.split('\n')[1] ?? '',
      lineNumber: 2,
      column,
      symbolName,
      disableWorkspaceSearch: true
    },
    hostOf(files)
  )
}

describe('Python import roots in monorepo workspaces', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearPythonImportRootsCache()
  })

  it('reads uv workspace members from pyproject.toml, single-line and multi-line', () => {
    const multi = [
      '[project]',
      'name = "root"',
      '[tool.uv.workspace]',
      'members = [',
      '  "libs/*",',
      "  'services/*',",
      ']',
      'exclude = ["services/legacy"]',
      '[tool.other]',
      'members = ["nope/*"]'
    ].join('\n')
    expect(parsePyprojectWorkspaceMembers(multi)).toEqual(['libs/*', 'services/*'])
    expect(
      parsePyprojectWorkspaceMembers('[tool.uv.workspace]\nmembers = ["libs/*", "services/*"]\n')
    ).toEqual(['libs/*', 'services/*'])
    expect(parsePyprojectWorkspaceMembers('[project]\nname = "x"\n')).toEqual([])
    expect(
      parsePyprojectWorkspaceMembers(
        '[tool.uv.workspace]\n# members = ["old"]\nmembers = ["packages/sdk"]\n'
      )
    ).toEqual(['packages/sdk'])
    expect(
      parsePyprojectWorkspaceMembers(
        "[project]\ndescription = '''It's useful.'''\n[tool.uv.workspace] # workspace\nmembers = [\"packages/sdk\"]\n"
      )
    ).toEqual(['packages/sdk'])
    expect(
      parsePyprojectWorkspaceMembers(
        '[project]\nabout = """a # not a comment"""\n[tool.uv.workspace]\nmembers = ["libs/*"]\n'
      )
    ).toEqual(['libs/*'])
    expect(
      parsePyprojectWorkspaceMembers(
        '[project]\ndescription = """quoted content""""\n[tool.uv.workspace] # workspace\nmembers = ["packages/sdk"]\n'
      )
    ).toEqual(['packages/sdk'])
    expect(
      parsePyprojectWorkspaceMembers(
        '[project]\ndescription = """\n[tool.uv.workspace]\nmembers = ["bogus"]\n"""\n\n[tool.uv.workspace]\nmembers = ["libs/acme-auth"]\n'
      )
    ).toEqual(['libs/acme-auth'])
    expect(
      parsePyprojectWorkspaceMembers(
        "[project]\ndescription = '''quoted ''content'''''\n[tool.uv.workspace]\nmembers = ['libs/*']\n"
      )
    ).toEqual(['libs/*'])
  })

  it('resolves absolute imports of packages under member src roots, including namespace packages', async () => {
    const files: Record<string, string> = {
      '/repo/pyproject.toml': '[tool.uv.workspace]\nmembers = ["libs/*", "services/*"]\n',
      '/repo/libs/acme-auth/src/acme/auth/models.py': 'class Model:\n    pass\n',
      '/repo/services/billing/src/billing/app/users.py': 'def list_users():\n    return []\n',
      '/repo/services/billing/src/billing/app/handlers/session.py': ''
    }
    const session = 'services/billing/src/billing/app/handlers/session.py'
    const billing = await definitionAt(
      files,
      session,
      'from billing.app import users\nusers.list_users()\n',
      'users',
      1
    )
    expect(billing.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'services/billing/src/billing/app/users.py:1'
    ])

    const acme = await definitionAt(
      files,
      session,
      'from acme.auth import models\nmodels.Model()\n',
      'models',
      1
    )
    expect(acme.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'libs/acme-auth/src/acme/auth/models.py:1'
    ])
  })

  it('falls back to editable-install .pth files when there is no workspace file', async () => {
    const files: Record<string, string> = {
      '/repo/.venv/lib/python3.12/site-packages/_acme_auth.pth': '/repo/libs/acme-auth/src\n',
      '/repo/libs/acme-auth/src/acme/auth/models.py': 'class Model:\n    pass\n',
      '/repo/libs/acme-auth/src/acme/auth/__init__.py': ''
    }
    const targets = await definitionAt(
      files,
      'services/billing/src/billing/app/handlers/session.py',
      'from acme.auth import models\nmodels.Model()\n',
      'models',
      1
    )
    expect(targets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'libs/acme-auth/src/acme/auth/models.py:1'
    ])
  })

  it('uses a bounded src fallback when the checkout has neither a workspace file nor a venv', async () => {
    const files: Record<string, string> = {
      '/repo/services/billing/src/billing/app/users.py': 'def list_users():\n    return []\n',
      '/repo/services/billing/src/billing/app/handlers/session.py': ''
    }
    const targets = await definitionAt(
      files,
      'services/billing/src/billing/app/handlers/session.py',
      'from billing.app import users\nusers.list_users()\n',
      'users',
      1
    )
    expect(targets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'services/billing/src/billing/app/users.py:1'
    ])
  })

  it('resolves a relative .pth entry from the site-packages directory, as Python does', async () => {
    const files: Record<string, string> = {
      '/repo/.venv/lib/python3.12/site-packages/editable.pth': '../../../../libs/acme-auth\n',
      '/repo/libs/acme-auth/acme/auth/models.py': 'class Model:\n    pass\n'
    }
    const targets = await definitionAt(
      files,
      'app/main.py',
      'from acme.auth import models\nmodels.Model()\n',
      'models',
      1
    )
    expect(targets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'libs/acme-auth/acme/auth/models.py:1'
    ])
  })

  it('does not read workspace metadata when no absolute import binds the symbol', async () => {
    const readFile = vi.fn(async () => ({ content: 'unused' }))
    const result = await findLanguageImportMatch(
      'python',
      '/repo',
      'src/app.py',
      'x = 1\n',
      'x = 1\n',
      'nope',
      readFile,
      'scope',
      async () => [],
      true
    )
    expect(result).toBeNull()
    expect(readFile).not.toHaveBeenCalled()
  })

  it('supports flat workspace members without a src directory', async () => {
    const files: Record<string, string> = {
      '/repo/pyproject.toml': '[tool.uv.workspace]\nmembers = ["packages/sdk"]\n',
      '/repo/packages/sdk/sdk/__init__.py': 'def make():\n    return 1\n',
      '/repo/app/main.py': ''
    }
    const targets = await definitionAt(
      files,
      'app/main.py',
      'from sdk import make\nmake()\n',
      'make',
      1
    )
    expect(targets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'packages/sdk/sdk/__init__.py:1'
    ])
  })
})
