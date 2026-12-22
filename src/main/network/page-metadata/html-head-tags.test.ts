import { expect, it } from 'vitest'
import { extractHtmlTitle, findIconHref } from './html-head-tags'

it('uses HTML numeric character-reference replacements in page titles', () => {
  expect(
    extractHtmlTitle('<title>&#128; &#x93;quoted&#x94; &#0; &#xD800; &#x110000; &#x1F600;</title>')
  ).toBe('€ “quoted” � � � 😀')
})

it('skips commented page metadata without treating quoted markers as comments', () => {
  const html = `<script>const marker = "<!--"</script>
    <!-- <title>Old</title><link rel="icon" href="/old.svg"> -->
    <title>Dashboard</title><link rel="icon" href="/dashboard.svg">`
  expect(extractHtmlTitle(html)).toBe('Dashboard')
  expect(findIconHref(html)).toBe('/dashboard.svg')
})
