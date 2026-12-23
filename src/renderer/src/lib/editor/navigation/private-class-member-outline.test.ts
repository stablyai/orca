import { expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'

it('lists TypeScript and JavaScript private class members in Go to Symbol', async () => {
  const ts = [
    'class Store {',
    '  #count = 0',
    '  static #cache = new Map()',
    '  #reset() {}',
    '  get #size() { return this.#count }',
    '}',
    ''
  ].join('\n')
  expect(
    (await findAllDefinitionsInText('typescript', ts)).map((s) => `${s.name}:${s.kind}`)
  ).toEqual(['Store:class', '#count:property', '#cache:property', '#reset:method', '#size:method'])

  const js = 'class Queue {\n  #items = []\n  #drain() {}\n}\n'
  expect(
    (await findAllDefinitionsInText('javascript', js)).map((s) => `${s.name}:${s.kind}`)
  ).toEqual(['Queue:class', '#items:property', '#drain:method'])
})

it('never lets class fields displace methods from the outline', async () => {
  const fields = Array.from({ length: 500 }, (_, index) => `  #field${index} = ${index}`)
  const crowded = ['class Crowded {', ...fields, '  #flush() {}', '}', ''].join('\n')
  for (const grammar of ['typescript', 'javascript'] as const) {
    const symbols = await findAllDefinitionsInText(grammar, crowded)
    expect(symbols).toHaveLength(500)
    expect(symbols.map((s) => s.name)).toContain('#flush')
  }
})
