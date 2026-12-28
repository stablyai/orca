import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LocalFile } from '../slack/slack-action-files'
import { replyWithHtmlPages } from './bot-reply-html-pages'
const SESSION_ID = '55555555-5555-4555-8555-555555555555'

beforeEach(() => {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', SESSION_ID)
  vi.stubEnv('ORCA_PANE_KEY', undefined)
  vi.stubEnv('ORCA_AGENT_PANE', undefined)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('keeps each HTML page whole when a case-insensitive disk folds their names together', async () => {
  const page = (title: string) =>
    `\`\`\`html\n<!doctype html>\n<html><head><title>${title}</title></head><body>${title}</body></html>\n\`\`\``
  const text = `${page('ΣΟΣ')}\n${page('σοσ')}`
  const uploaded: { name: string; body: string | undefined }[] = []
  const stage = vi.fn(async (files: LocalFile[]) => {
    for (const file of files) {
      const body = /<body>(.*)<\/body>/.exec(await readFile(file.path, 'utf8'))?.[1]
      uploaded.push({ name: file.name, body })
    }
    return ['F1', 'F2']
  })

  await expect(replyWithHtmlPages(text, stage, async (ids) => ids)).resolves.toStrictEqual({
    files: 2,
    sent: ['F1', 'F2']
  })
  expect(uploaded).toStrictEqual([
    { name: 'σος.html', body: 'ΣΟΣ' },
    { name: 'σοσ.html', body: 'σοσ' }
  ])
})

it('names a page from its title text, not from the character references that spell it', async () => {
  const text =
    '```html\n<!doctype html>\n<html><head><title>Q&amp;A: Bob&#39;s &#x43;af&#xE9; plan</title></head><body>x</body></html>\n```'
  const stage = async (files: LocalFile[]) => files.map((file) => file.name)

  await expect(replyWithHtmlPages(text, stage, async (names) => names)).resolves.toStrictEqual({
    files: 1,
    sent: ['q-a-bob-s-café-plan.html']
  })
})

it('names pages from titles with comparison signs and never after a Windows device', async () => {
  const text = [
    '<title data-test="a > b">Budget < $500</title  >',
    '<!-- <title> --><script>"<title>"</script><title>Report</title>',
    '<title>COM¹</title>',
    '<title>com1</title>'
  ]
    .map((head) => `\`\`\`html\n<html><head>${head}</head></html>\n\`\`\``)
    .join('\n')
  const stage = async (files: LocalFile[]) => files.map((file) => file.name)

  await expect(replyWithHtmlPages(text, stage, async (names) => names)).resolves.toStrictEqual({
    files: 4,
    sent: ['budget-500.html', 'report.html', '_com1.html', '_com1-2.html']
  })
})
