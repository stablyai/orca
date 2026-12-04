import { afterEach, expect, it } from 'vitest'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openCustomBrowser, validateCustomBrowsers } from './custom-browser-launch'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

it('keeps custom profile arguments and the URL separate across a real executable launch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-browser-argv-'))
  directories.push(directory)
  const fixture = join(directory, 'record.cjs')
  const output = join(directory, 'argv.json')
  await writeFile(
    fixture,
    "require('node:fs').writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)))"
  )
  const browsers = [
    {
      id: 'work',
      name: 'Work browser',
      executable: process.execPath,
      args: [fixture, output, '--profile-directory=Work Profile', 'literal;$HOME&value']
    }
  ]
  await openCustomBrowser(browsers, 'work', 'https://example.com/?x=one&y=two#fragment')
  await expect
    .poll(async () => {
      try {
        return JSON.parse(await readFile(output, 'utf8'))
      } catch {
        return null
      }
    })
    .toEqual([
      '--profile-directory=Work Profile',
      'literal;$HOME&value',
      'https://example.com/?x=one&y=two#fragment'
    ])
  await expect(openCustomBrowser(browsers, 'work', 'file:///tmp/private')).rejects.toThrow(
    'Invalid browser URL'
  )
  await expect(openCustomBrowser(browsers, '/bin/sh', 'https://example.com')).rejects.toThrow(
    'Custom browser is unavailable'
  )
  expect(() =>
    validateCustomBrowsers([{ ...browsers[0], executable: 'relative-command' }])
  ).toThrow('Invalid custom browser')
  expect(() => validateCustomBrowsers([{ ...browsers[0], args: ['bad\0argument'] }])).toThrow(
    'Invalid custom browser'
  )
})
