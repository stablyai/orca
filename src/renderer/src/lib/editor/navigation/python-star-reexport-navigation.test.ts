import { expect, it } from 'vitest'
import { listDirOf } from './navigation-host.test-fixture'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost,
  type ResolveDefinitionRequest
} from './symbol-definition-resolver'

const GADGET = 'def gadget():\n    return 1\n'

async function resolveGadget(
  packageFiles: Record<string, string>,
  name = 'gadget'
): Promise<{ targets: string[]; reads: string[] }> {
  const files: Record<string, string> = { [`/repo/pkg/${name}.py`]: 'VALUE = 1\n' }
  for (const [path, content] of Object.entries(packageFiles)) {
    files[`/repo/pkg/${path}`] = content
  }
  const reads: string[] = []
  const host: DefinitionSearchHost = {
    searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
    pathsExist: async (paths) => paths.map((path) => path in files),
    readFile: async (path) => {
      reads.push(path)
      return path in files ? { content: files[path] } : null
    },
    listDir: listDirOf(files)
  }
  const request: ResolveDefinitionRequest = {
    worktreePath: '/repo',
    filePath: '/repo/main.py',
    relativePath: 'main.py',
    languageId: 'python',
    sourceText: `from pkg import ${name}\n${name}()\n`,
    lineText: `${name}()`,
    lineNumber: 2,
    column: 1,
    symbolName: name,
    disableWorkspaceSearch: true
  }
  clearDefinitionResolutionCache()
  const targets = await resolveSymbolDefinitions(request, host)
  return { targets: targets.map((t) => `${t.relativePath}:${t.line}`), reads }
}

const REEXPORTED: readonly [string, string, Record<string, string>][] = [
  ['a star import', 'pkg/impl.py:1', { '__init__.py': 'from .impl import *\n', 'impl.py': GADGET }],
  [
    'an absolute star import',
    'pkg/impl.py:1',
    { '__init__.py': 'from pkg.impl import *\n', 'impl.py': GADGET }
  ],
  [
    'a star import whose module path contains the name',
    'pkg/gadget_impl.py:1',
    { '__init__.py': 'from .gadget_impl import *\n', 'gadget_impl.py': GADGET }
  ],
  [
    'the last of two star imports',
    'pkg/b.py:1',
    { '__init__.py': 'from .a import *\nfrom .b import *\n', 'a.py': GADGET, 'b.py': GADGET }
  ],
  [
    'a nested star import',
    'pkg/inner/core.py:1',
    {
      '__init__.py': 'from .inner import *\n',
      'inner/__init__.py': 'from .core import *\n',
      'inner/core.py': GADGET
    }
  ],
  [
    'a named import in the star-imported module',
    'pkg/core.py:1',
    {
      '__init__.py': 'from .impl import *\n',
      'impl.py': 'from .core import gadget\n',
      'core.py': GADGET
    }
  ],
  [
    'a name listed in `__all__`',
    'pkg/impl.py:2',
    { '__init__.py': 'from .impl import *\n', 'impl.py': `__all__ = ["gadget"]\n${GADGET}` }
  ]
]

it.each(REEXPORTED)('follows %s ahead of a same-named submodule', async (_case, target, files) => {
  expect((await resolveGadget(files)).targets).toEqual([target])
})

const NOT_REEXPORTED: readonly [string, Record<string, string>][] = [
  ['`__all__` is empty', { 'impl.py': `__all__ = []\n${GADGET}` }],
  [
    '`__all__` omits the name',
    { 'impl.py': `__all__ = [\n    "other",  # "gadget"\n]\n${GADGET}` }
  ],
  ['only a method has the name', { 'impl.py': `class Tool:\n    ${GADGET.trim()}\n` }],
  [
    'only the star-imported package has such a submodule',
    {
      'impl/__init__.py': '',
      'impl/gadget.py': 'VALUE = 2\n'
    }
  ]
]

it.each(NOT_REEXPORTED)('keeps the submodule when %s', async (_case, files) => {
  const packageFiles = { '__init__.py': 'from .impl import *\n', ...files }
  expect((await resolveGadget(packageFiles)).targets).toEqual(['pkg/gadget.py:1'])
})

it('keeps the submodule for an underscore name without `__all__`', async () => {
  const files = { '__init__.py': 'from .impl import *\n', 'impl.py': 'def _gadget(): pass\n' }
  expect((await resolveGadget(files, '_gadget')).targets).toEqual(['pkg/_gadget.py:1'])
})

it('reads each module of a converging star-import graph once, up to the limit', async () => {
  const names = Array.from({ length: 20 }, (_, index) => `m${index}`)
  const stars = names.map((name) => `from .${name} import *\n`).join('')
  const files = Object.fromEntries(names.map((name) => [`${name}.py`, stars]))
  const { targets, reads } = await resolveGadget({ '__init__.py': stars, ...files })
  expect(targets).toEqual(['pkg/gadget.py:1'])
  expect(reads.length).toBe(9)
})
