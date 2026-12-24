import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

const PROMOTED_SOURCE = [
  '<?php',
  'class User {',
  '  public function __construct(',
  '    private readonly string $name,',
  '    protected int $age = 0,',
  '    string $plain = "",',
  '  ) {}',
  '  public function greet(): string { return $this->name; }',
  '}',
  ''
].join('\n')

describe('PHP promoted constructor properties in Go to Symbol', () => {
  it('lists promoted constructor parameters as outline-only properties', async () => {
    const symbols = await findAllDefinitionsInText('php', PROMOTED_SOURCE)
    expect(symbols.map((s) => `${s.name}:${s.kind}:${s.outlineOnly}`)).toEqual([
      'User:class:false',
      '__construct:method:false',
      '$name:property:true',
      '$age:property:true',
      'greet:method:false'
    ])
    expect(await findDefinitionsInText('php', PROMOTED_SOURCE, '$name')).toEqual([])
  })
})
