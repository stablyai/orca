import { expect, it } from 'vitest'
import { readHeadTags } from './head-parser'

it('uses HTML numeric character-reference replacements in page titles', () => {
  expect(
    readHeadTags('<title>&#128; &#x93;quoted&#x94; &#0; &#xD800; &#x110000; &#x1F600;</title>')
      .title
  ).toBe('€ “quoted” � � � 😀')
})

it('skips commented page metadata without treating quoted markers as comments', () => {
  const html = `<script>const marker = "<!--"</script>
    <!-- <title>Old</title><link rel="icon" href="/old.svg"> -->
    <title>Dashboard</title><link rel="icon" href="/dashboard.svg" HREF="/old.svg">`
  const tags = readHeadTags(html)
  expect(tags.title).toBe('Dashboard')
  expect(tags.iconHref).toBe('/dashboard.svg')
})

it('waits for the real head cutoff when a select ignores an end tag', () => {
  const prefix = '<head><select></head/>'
  expect(readHeadTags(prefix).closed).toBe(false)
  const page = readHeadTags(`${prefix}</select><title>Dashboard</title></head>`)
  expect(page.title).toBe('Dashboard')
  expect(page.closed).toBe(true)
})
