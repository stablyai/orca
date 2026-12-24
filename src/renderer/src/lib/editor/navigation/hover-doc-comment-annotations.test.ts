import { describe, expect, it } from 'vitest'
import type { LanguageFamilyId } from './language-grammar-registry'
import { extractDeclarationSnippet } from './symbol-hover-resolver'

/** The doc comment hover shows for the declaration on the last line of `source`. */
function docAboveLastLine(source: string, family: LanguageFamilyId): string | null | undefined {
  return extractDeclarationSnippet(source, source.split('\n').length, family)?.docComment
}

const DOCUMENTED: readonly [string, LanguageFamilyId, string][] = [
  [
    'a multi-line Java annotation above a single-line one',
    'java',
    '/** Doc. */\n@Operation(\n    summary = "Find orders"\n)\n@GetMapping("/orders")\nList<Order> find();'
  ],
  [
    'nested Java annotations',
    'java',
    '/** Doc. */\n@Entity\n@Table(name = "orders",\n    indexes = {\n        @Index(columnList = "id"),\n        @Index(columnList = "at") })\npublic class Order {'
  ],
  [
    'a Java text block',
    'java',
    '/** Doc. */\n@Query("""\n    select count(o) from Order o\n    """)\nlong total();'
  ],
  [
    'parens in annotation strings and comments',
    'java',
    '/** Doc. */\n@Pattern(\n    regexp = "\\\\(", // an opening (\n    message = ")"\n) // checked\nString code;'
  ],
  [
    'two Java annotations on one line',
    'java',
    '/** Doc. */\n@Valid @Size(\n    max = 10\n)\nString name;'
  ],
  [
    'a TypeScript decorator',
    'ecmascript',
    "/** Doc. */\n@Component({\n  selector: 'app-order'\n})\nexport class OrderComponent {"
  ],
  ['a Python decorator', 'python', '# Doc.\n@app.get(\n    "/orders"\n)\ndef find_orders():'],
  ['a Rust attribute', 'rust', '/// Doc.\n#[derive(\n    Debug,\n)]\npub struct Order {'],
  ['a PHP attribute', 'php', "/** Doc. */\n#[Table(\n    name: 'orders'\n)]\nclass Order {"],
  ['a C# attribute', 'csharp', '/// Doc.\n[HttpGet("orders")]\npublic int Find() {'],
  ['a multi-line C# attribute', 'csharp', '/// Doc.\n[Route(\n    "orders")]\npublic int Find() {'],
  [
    'a decorator whose template literal closes on the last line',
    'ecmascript',
    '/** Doc. */\n@decorate(\n  `first\nlast`)\nclass Example {'
  ],
  [
    'an unbalanced paren in a Java text block',
    'java',
    '/** Doc. */\n@Query("""\n    select o from Order o where o.label like \'(draft%\'\n    """)\nList<Order> find();'
  ],
  [
    'an unbalanced paren in a Python triple-quoted string',
    'python',
    '# Doc.\n@app.get("/orders", description="""\n  1) all orders\n""")\ndef find_orders():'
  ],
  [
    'an unbalanced paren in a C# raw string',
    'csharp',
    '/// Doc.\n[Example("""\n    1) all orders\n    """)]\npublic int Find() {'
  ],
  ['a generic decorator', 'ecmascript', '/** Doc. */\n@Input<Order>()\norder() {'],
  [
    'a decorator with a function type argument',
    'ecmascript',
    '/** Doc. */\n@Input<() => void>()\norder() {'
  ],
  ['a chained decorator', 'python', '# Doc.\n@app.route("/orders").get\ndef find_orders():'],
  ['an annotation with a trailing comment', 'java', '/** Doc. */\n@Override // note\nvoid next() {']
]

const DOCUMENTED_BELOW_ANNOTATION: readonly [string, LanguageFamilyId, string][] = [
  ['a Rust attribute', 'rust', '#[derive(Debug)]\n/// Wraps a [`Bar`].\npub struct Foo {'],
  ['a documented Java annotation', 'java', '/** Other. */\n@A\n/** Wraps a [`Bar`]. */\nvoid b();'],
  ['a TypeScript decorator', 'ecmascript', '@Input()\n/** Wraps a [`Bar`]. */\nlabel() {']
]

const UNDOCUMENTED: readonly [string, LanguageFamilyId, string][] = [
  ['a call', 'java', '/** Other. */\nregister(\n    first\n)\nvoid next() {'],
  [
    'an annotated member that ends in a call',
    'ecmascript',
    '/** Other. */\n@observable total = sum(\n  prices\n)\nnext() {'
  ],
  ['an array literal', 'ecmascript', '/** Other. */\n[\n  first\n]\nfunction next() {'],
  [
    'an annotated member on one line',
    'java',
    '/** Other. */\n@Column(name = "x") private String name;\nvoid next() {'
  ],
  [
    'text inside a template literal',
    'ecmascript',
    'const text = `\n/** Other. */\n@fake(\n)`\nfunction next() {'
  ],
  ['an unclosed annotation', 'java', '/** Other. */\n@Operation(\n    first\nvoid next() {']
]

describe('hover doc comment above annotations', () => {
  it.each(DOCUMENTED)('is found past %s', (_case, family, source) => {
    expect(docAboveLastLine(source, family)).toBe('Doc.')
  })

  it.each(DOCUMENTED_BELOW_ANNOTATION)(
    'is the one nearest the declaration below %s',
    (_case, family, source) => {
      expect(docAboveLastLine(source, family)).toBe('Wraps a [`Bar`].')
    }
  )

  it.each(UNDOCUMENTED)(
    'is not taken from another declaration past %s',
    (_case, family, source) => {
      expect(docAboveLastLine(source, family)).toBeNull()
    }
  )
})
