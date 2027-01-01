import { describe, expect, it } from 'vitest'
import { findLocalSymbolImport } from './import-path-resolver'
import { findNamedReexportAtCursor } from './named-reexport-specifiers'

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
})
