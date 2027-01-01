import { describe, expect, it } from 'vitest'
import { findLocalSymbolImport } from './import-path-resolver'
import { findNamedReexportAtCursor } from './named-reexport-specifiers'
import { extractJavaPackageName } from './package-sibling-resolver'
import {
  findJavaLocalSymbolImport,
  findJavaTypeImport,
  findPythonAbsoluteSymbolImport
} from './polyglot-import-resolvers'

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
    expect(findPythonAbsoluteSymbolImport('from 应用.模块 import total', 'total')).toMatchObject({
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

  it('follows Java imports and packages with non-ASCII identifiers', () => {
    const source = [
      'package app;',
      'import 示例.工具.计算器;',
      'import static 示例.工具.计算器.相加;',
      'import 示例.模型.*;',
      'class Main {}'
    ].join('\n')
    const currentPath = 'src/main/java/app/Main.java'
    expect(findJavaLocalSymbolImport(source, currentPath, '计算器')).toMatchObject({
      importedName: '计算器',
      candidates: expect.arrayContaining(['src/main/java/示例/工具/计算器.java'])
    })
    expect(findJavaLocalSymbolImport(source, currentPath, '相加')).toMatchObject({
      importedName: '相加',
      candidates: expect.arrayContaining(['src/main/java/示例/工具/计算器.java'])
    })
    expect(findJavaLocalSymbolImport(source, currentPath, '用户')).toMatchObject({
      importedName: '用户',
      candidates: expect.arrayContaining(['src/main/java/示例/模型/用户.java'])
    })
    expect(extractJavaPackageName('package 示例.工具;\nclass 计算器 {}')).toBe('示例.工具')

    const typeImport = findJavaTypeImport({
      sourceText: source,
      lineText: '  计算器 c;',
      lineNumber: 5,
      column: 3,
      symbolName: '计算器'
    })
    expect(typeImport?.isNamedLike('src/main/java/示例/工具/计算器.java')).toBe(true)
    expect(typeImport?.isDeclaredIn('package 示例.工具;\nclass 计算器 {}')).toBe(true)
    expect(typeImport?.isDeclaredIn('package 其他.工具;\nclass 计算器 {}')).toBe(false)

    const nestedImport = findJavaTypeImport({
      sourceText: 'package app;\nimport 示例.外部.内部;\nclass Main {}',
      lineText: '  内部 c;',
      lineNumber: 3,
      column: 3,
      symbolName: '内部'
    })
    expect(nestedImport?.isNamedLike('src/main/java/示例/外部.java')).toBe(true)
    expect(nestedImport?.isDeclaredIn('package 示例;\nclass 外部 { class 内部 {} }')).toBe(true)

    const asciiImport = findJavaTypeImport({
      sourceText: 'package app;\nimport com.acme.Widget;\nclass Main {}',
      lineText: '  Widget w;',
      lineNumber: 3,
      column: 3,
      symbolName: 'Widget'
    })
    expect(asciiImport?.isNamedLike('src/main/java/com/acme/Widget.java')).toBe(true)
    expect(asciiImport?.isNamedLike('src/main/java/com/acme.java')).toBe(false)
  })
})
