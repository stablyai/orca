import { describe, expect, it } from 'vitest'
import { findLocalSymbolImport } from './import-path-resolver'
import { findNamedReexportAtCursor } from './named-reexport-specifiers'
import { findPythonAbsoluteSymbolImport } from './polyglot-import-resolvers'

describe('non-ASCII import aliases', () => {
  it('follows import and re-export aliases with non-ASCII identifiers', () => {
    expect(
      findLocalSymbolImport(`import { 计数 as total } from './impl'`, 'total', 'ecmascript')
    ).toEqual({ specifier: './impl', importedName: '计数' })
    expect(
      findLocalSymbolImport(`import { total as 计数 } from './impl'`, '计数', 'ecmascript')
    ).toEqual({ specifier: './impl', importedName: 'total' })
    expect(findLocalSymbolImport(`import 计数 from './impl'`, '计数', 'ecmascript')).toEqual({
      specifier: './impl',
      importedName: '计数',
      isDefault: true
    })
    expect(
      findLocalSymbolImport(`import * as 命名空间 from './impl'`, '命名空间', 'ecmascript')
    ).toEqual({ specifier: './impl', importedName: '命名空间', isNamespace: true })

    const reexport = `export { 计数 as total } from './impl'`
    expect(findNamedReexportAtCursor(reexport, 1, reexport.indexOf('total') + 1, 'total')).toEqual({
      specifier: './impl',
      importedName: '计数'
    })
  })

  it('follows Python import aliases and modules with non-ASCII identifiers', () => {
    expect(findLocalSymbolImport('from .impl import 计数 as total', 'total', 'python')).toEqual({
      specifier: '.impl',
      importedName: '计数'
    })
    expect(findLocalSymbolImport('from .impl import total as 计数', '计数', 'python')).toEqual({
      specifier: '.impl',
      importedName: 'total'
    })
    expect(findLocalSymbolImport('from .模块 import total', 'total', 'python')).toEqual({
      specifier: '.模块',
      importedName: 'total'
    })
    expect(
      findPythonAbsoluteSymbolImport('from app.impl import 计数 as total', 'total')
    ).toMatchObject({ importedName: '计数' })
    expect(
      findPythonAbsoluteSymbolImport('from 应用.模块 import total', 'total')
    ).toMatchObject({
      importedName: 'total',
      candidates: expect.arrayContaining(['应用/模块.py'])
    })
    expect(findPythonAbsoluteSymbolImport('import 应用.模块 as mod', 'mod')).toMatchObject({
      importedName: 'mod',
      isModuleTarget: true,
      candidates: expect.arrayContaining(['应用/模块.py'])
    })
    expect(findPythonAbsoluteSymbolImport('import 模块', '模块')).toMatchObject({
      importedName: '模块',
      isModuleTarget: true,
      candidates: expect.arrayContaining(['模块.py'])
    })
  })
})
