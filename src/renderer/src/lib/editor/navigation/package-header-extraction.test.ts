import { describe, expect, it } from 'vitest'
import { extractGoPackageName, extractJavaPackageName } from './package-sibling-resolver'

describe('package declaration extraction after long comment headers', () => {
  it('reads the package name beyond a leading comment block longer than 4KB', () => {
    const header = `/*\n${' * license line\n'.repeat(500)} */\n`
    const goHeader = `// license\n${'// notice line\n'.repeat(400)}`
    expect(extractJavaPackageName(`${header}package com.acme.app;\n`)).toBe('com.acme.app')
    expect(extractGoPackageName(`${goHeader}package app\n`)).toBe('app')
    expect(extractJavaPackageName('/* unterminated package fake;')).toBeNull()
    expect(extractGoPackageName('// no package here')).toBeNull()
  })

  it('reads a Java package declared after an annotation', () => {
    const header = `/*\n${' * license line\n'.repeat(500)} */\n`
    expect(extractJavaPackageName(`${header}@Deprecated\npackage com.acme.app;\n`)).toBe(
      'com.acme.app'
    )
  })

  it('gives up on a leading comment longer than 64 KB', () => {
    const header = `/*\n${' * license line\n'.repeat(5000)} */\n`
    expect(extractJavaPackageName(`${header}package com.acme.app;\n`)).toBeNull()
  })
})
