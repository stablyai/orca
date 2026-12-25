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
