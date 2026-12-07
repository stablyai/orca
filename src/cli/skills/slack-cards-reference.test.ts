import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { validateSlackCard } from '../../shared/connector-slack-card'
import { main } from '../index'

it('serves the bundled Slack cards reference with a valid card example', async () => {
  const source = readFileSync(
    resolve(__dirname, '../../../skill-guides/orca-cli/references/slack-cards.md'),
    'utf8'
  ).replace(/\r\n/g, '\n')
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const exitCode = process.exitCode
  let markdown: string
  try {
    await main(['skills', 'get', 'orca-cli', '--reference', 'slack-cards'])
    markdown = stdout.mock.calls.map(([chunk]) => String(chunk)).join('')
  } finally {
    stdout.mockRestore()
    process.exitCode = exitCode
  }

  expect(markdown).toBe(source)
  const example = markdown.match(/^```json\n([\s\S]+?)\n```$/m)
  expect(example).not.toBeNull()
  expect(validateSlackCard(JSON.parse(example![1]!))).toMatchObject({ ok: true })
})
