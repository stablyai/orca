import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearComposerPsr4Cache } from './language-import-resolvers'
import { clearJavaSiblingDirCache } from './package-sibling-resolver'
import {
  findCppLocalSymbolCandidates,
  findJavaLocalSymbolImport,
  findPythonAbsoluteSymbolImport
} from './polyglot-import-resolvers'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'

describe('Python, Java, and C/C++ direct import & sibling resolution (zero ripgrep)', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
    clearJavaSiblingDirCache()
  })

  it('resolves Python repo-local absolute imports (`from app.pkg import fn as alias`, `src/` layout, and `import pkg.mod`) without ripgrep', async () => {
    const files: Record<string, string> = {
      '/repo/src/app/billing.py': [
        '# Charges a customer card.',
        'def charge_card(amount: int) -> bool:',
        '    return amount > 0',
        ''
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }

    const pyCaller = `from app.billing import charge_card as bill\nbill(42)\n`
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app/main.py',
        relativePath: 'src/app/main.py',
        languageId: 'python',
        sourceText: pyCaller,
        lineText: 'bill(42)',
        lineNumber: 2,
        column: 2,
        symbolName: 'bill'
      },
      host,
      () => 'python'
    )
    expect(hover?.signature).toBe('def charge_card(amount: int) -> bool:')
    expect(hover?.locationLabel).toBe('src/app/billing.py:2')
    expect(searchFiles).not.toHaveBeenCalled()

    // `import app.billing as b` resolves as a module target (line 1) even without a `def b`.
    const modTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app/main.py',
        relativePath: 'src/app/main.py',
        languageId: 'python',
        sourceText: `import app.billing as b\nb.charge_card(1)\n`,
        lineText: 'b.charge_card(1)',
        lineNumber: 2,
        column: 1,
        symbolName: 'b',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(modTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/app/billing.py:1'])

    const subMod = findPythonAbsoluteSymbolImport(`from app import billing\n`, 'billing')
    expect(subMod?.pythonSubmoduleCandidates).toContain('src/app/billing.py')
  })

  it('resolves Java explicit/static imports (across src/test/java -> src/main/java) and same-package siblings with package checks', async () => {
    const files: Record<string, string> = {
      '/repo/svc/src/main/java/com/acme/billing/InvoiceService.java': [
        'package com.acme.billing;',
        '/** Creates customer invoices. */',
        'public class InvoiceService {',
        '  public static void issue() {}',
        '}',
        ''
      ].join('\n'),
      '/repo/svc/src/main/java/com/acme/app/Helper.java': [
        'package com.acme.app;',
        'public class Helper {}',
        ''
      ].join('\n'),
      '/repo/svc/src/main/java/com/acme/app/WrongPkg.java': [
        'package com.other;',
        'public class Helper {}',
        ''
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: async () => [
        { name: 'Main.java', isDirectory: false },
        { name: 'WrongPkg.java', isDirectory: false },
        { name: 'Helper.java', isDirectory: false }
      ]
    }

    // Test file under `svc/src/test/java` imports class from `svc/src/main/java`.
    const testSrc = [
      'package com.acme.app;',
      'import com.acme.billing.InvoiceService;',
      'class MainTest { InvoiceService svc; }',
      ''
    ].join('\n')
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/svc/src/test/java/com/acme/app/MainTest.java',
        relativePath: 'svc/src/test/java/com/acme/app/MainTest.java',
        languageId: 'java',
        sourceText: testSrc,
        lineText: 'class MainTest { InvoiceService svc; }',
        lineNumber: 3,
        column: 20,
        symbolName: 'InvoiceService'
      },
      host,
      () => 'java'
    )
    expect(hover?.locationLabel).toBe('svc/src/main/java/com/acme/billing/InvoiceService.java:3')
    expect(hover?.docComment).toBe('Creates customer invoices.')
    expect(searchFiles).not.toHaveBeenCalled()

    // Same-package sibling `.java` resolves `Helper.java` and skips mismatched `package com.other;`.
    const siblingTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/svc/src/main/java/com/acme/app/Main.java',
        relativePath: 'svc/src/main/java/com/acme/app/Main.java',
        languageId: 'java',
        sourceText: `package com.acme.app;\nclass Main { Helper h; }\n`,
        lineText: 'class Main { Helper h; }',
        lineNumber: 2,
        column: 15,
        symbolName: 'Helper',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(siblingTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'svc/src/main/java/com/acme/app/Helper.java:2'
    ])

    // Static import resolves to declaring class file.
    const staticImp = findJavaLocalSymbolImport(
      `package com.acme.app;\nimport static com.acme.billing.InvoiceService.issue;\n`,
      'svc/src/main/java/com/acme/app/Main.java',
      'issue'
    )
    expect(staticImp?.candidates).toContain(
      'svc/src/main/java/com/acme/billing/InvoiceService.java'
    )
  })

  it('resolves C/C++ paired header/source files (`src/ <-> include/`) and local `#include "..."` while blocking traversal/absolute paths', async () => {
    const files: Record<string, string> = {
      '/repo/include/net/codec.hpp': [
        '// Decodes a wire frame.',
        'int decodeFrame(int len);',
        ''
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }

    const cppSrc = `#include "net/codec.hpp"\nint run() { return decodeFrame(8); }\n`
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/net/codec.cpp',
        relativePath: 'src/net/codec.cpp',
        languageId: 'cpp',
        sourceText: cppSrc,
        lineText: 'int run() { return decodeFrame(8); }',
        lineNumber: 2,
        column: 22,
        symbolName: 'decodeFrame'
      },
      host,
      () => 'cpp'
    )
    expect(hover?.locationLabel).toBe('include/net/codec.hpp:2')
    expect(hover?.docComment).toBe('Decodes a wire frame.')
    expect(searchFiles).not.toHaveBeenCalled()

    // Absolute & escaping `#include` directives must be rejected.
    const bad = findCppLocalSymbolCandidates(
      `#include "/etc/passwd"\n#include "../../../secret.h"\n`,
      'src/app.cpp',
      'x'
    )
    expect(bad?.candidates.some((c) => c.includes('passwd') || c.includes('secret'))).toBe(false)
  })
})
