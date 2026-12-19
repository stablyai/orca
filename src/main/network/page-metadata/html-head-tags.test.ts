import { expect, it } from 'vitest'
import { extractHtmlTitle, findIconHref } from './html-head-tags'

it('uses HTML numeric character-reference replacements in page titles', () => {
  expect(
    extractHtmlTitle('<title>&#128; &#x93;quoted&#x94; &#0; &#xD800; &#x110000; &#x1F600;</title>')
  ).toBe('€ “quoted” � � � 😀')
})

it('ignores commented-out starter metadata when reading a development server page', () => {
  const html = `<head>
    <meta name="description" content="How to write <!-- comments" />
    <script>const commentOpener = "</scripture><!--"</script>
    <!-- <title>Vite + React</title>
         <link rel="icon" href="/vite.svg" /> -->
    <title>Dashboard</title>
    <link rel="icon" href="/dashboard.svg" />
  </head>`
  expect([extractHtmlTitle(html), findIconHref(html)]).toEqual(['Dashboard', '/dashboard.svg'])
})
