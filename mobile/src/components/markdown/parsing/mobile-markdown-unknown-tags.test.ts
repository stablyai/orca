import { describe, expect, it } from 'vitest'
import type { Nodes } from 'mdast'
import { commentMarkdownAllowedTagNames } from '../../../../../src/shared/markdown/comment-markdown-sanitize-schema'
import { mobileMarkdownAllowedTagNames } from './mobile-markdown-allowed-tag-names'
import { plainText } from './mobile-markdown-plain-text'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

const blocks = (source: string, chat = true): string[] =>
  parseMobileMarkdownTree(source, false, chat).children.map(plainText)

function types(node: Nodes): string[] {
  return [node.type, ...('children' in node ? node.children.flatMap(types) : [])]
}

describe('tags chat does not draw', () => {
  it('shows component and tag names as typed in chat, while a README still drops its tags', () => {
    expect({
      plan: blocks('1. Replace <Modal /> with a <dialog>'),
      ownMessage: blocks('why does <Header /> render twice inside <Layout>?'),
      attribute: blocks('Wrap it in <Suspense fallback={null}>…</Suspense><!-- why -->'),
      block: blocks('Then:\n\n<AppProviders>\n  <Router />\n</AppProviders>\n\nRestart.'),
      selfClosed: blocks('<section /> is empty'),
      code: blocks('<div>Use `<Card />` in<Row /></div>\n\n<code><Card /></code>'),
      inequality: blocks('<div>\nUse `n<max` or `c>d`, i<len now\n> quote\n</div>'),
      arrow: blocks(
        '<div>\n<Box onClick={() => go()} css={{ a: 1 }}\n  label="$" x={`$${b}`} />\n</div>'
      ),
      after: blocks('<div>\n- one\n  <Row />\n  two\n<Foo />\nAfter\n</div>'),
      // Trying each value two ways would take this 2^60 steps.
      unfinished: blocks(`<div>\n<Foo${' a={a}'.repeat(60)}`),
      steps: blocks('<div>\n1. Open\n<Provider>\n2. Save\n</div>'),
      php: blocks('<details>\n<?php echo "<title>"; ?>\n</details>'),
      fence: blocks('<div>```jsx\n<Layout>\n  <Modal />\n</Layout>\n```</div>'),
      wrapped: blocks('<example>\n2. a <b>c</b>\n</example>'),
      indented: blocks('<Card>\n  <div>\n    Hello **x**\n  </div>\n</Card>'),
      path: blocks(
        '<div>https://a.test/<id> C:\\<span><name></span> <code>C:\\<name></code></div>'
      ),
      generics: blocks('Map<string, Foo> and Array<object>'),
      readme: blocks('<p align="center">\n  <my-logo /><strong>Orca</strong> runs\n</p>', false)
    }).toEqual({
      plan: ['Replace <Modal /> with a <dialog>'],
      ownMessage: ['why does <Header /> render twice inside <Layout>?'],
      attribute: ['Wrap it in <Suspense fallback={null}>…</Suspense>'],
      block: ['Then:', '<AppProviders>\n<Router />\n</AppProviders>', 'Restart.'],
      selfClosed: ['<section /> is empty'],
      code: ['Use <Card /> in<Row />', '<Card />'],
      inequality: ['Use n<max or c>d, i<len now', 'quote'],
      arrow: ['<Box onClick={() => go()} css={{ a: 1 }}\n  label="$" x={`$${b}`} />'],
      after: ['one<Row />two', '<Foo />', 'After'],
      unfinished: [`<Foo${' a={a}'.repeat(60)}`],
      steps: ['Open\n<Provider>Save'],
      php: ['<?php echo "<title>"; ?>'],
      fence: ['<Layout>\n  <Modal />\n</Layout>'],
      wrapped: ['<example>', 'a c', '</example>'],
      indented: ['<Card>', 'Hello x', '</Card>'],
      path: ['https://a.test/<id> C:\\<name> C:\\<name>'],
      generics: ['Map<string, Foo> and Array<object>'],
      readme: ['Orca runs']
    })
  })

  it('never reads Markdown or HTML inside a tag it shows', () => {
    // An image node would make the phone read that path on the host.
    const source =
      '<div><x:y a="![pic](/etc/secret.png) [l](https://evil.test) <b>">hi</x:y>\n<b>bold</b></div>'
    const root = parseMobileMarkdownTree(source, false, true)
    expect(plainText(root)).toBe(
      '<x:y a="![pic](/etc/secret.png) [l](https://evil.test) <b>">hi</x:y>\nbold'
    )
    expect(types(root)).toEqual(['root', 'paragraph', 'text', 'strong', 'text'])
    const stray = parseMobileMarkdownTree(
      "<div><Foo it's ![pic](/etc/secret.png)></Foo></div>",
      false,
      true
    )
    expect(types(stray)).toEqual(['root', 'paragraph', 'text'])
    const script = '<script>\n![pic](/etc/secret.png)\n</script>'
    expect(types(parseMobileMarkdownTree(script, false, true))).toEqual([
      'root',
      'paragraph',
      'text'
    ])
  })

  it('draws exactly the tags desktop allows', () => {
    expect([...mobileMarkdownAllowedTagNames].sort()).toEqual(
      [...commentMarkdownAllowedTagNames].sort()
    )
  })
})
