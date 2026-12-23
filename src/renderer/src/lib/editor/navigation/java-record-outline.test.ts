import { expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

it('includes a Java record compact constructor as a separate outline symbol', async () => {
  const source =
    'record Port(int number) {\n  Port { if (number < 1) throw new IllegalArgumentException(); }\n}'
  const symbols = await findAllDefinitionsInText('java', source)
  expect(
    symbols.map(({ name, kind, line, outlineOnly }) => [name, kind, line, outlineOnly])
  ).toEqual([
    ['Port', 'struct', 1, false],
    ['Port', 'method', 2, true]
  ])
  expect((await findDefinitionsInText('java', source, 'Port')).map(({ line }) => line)).toEqual([1])
})
