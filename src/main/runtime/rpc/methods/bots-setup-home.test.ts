import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const METHODS_DIR = import.meta.dirname
const MAIN = join(METHODS_DIR, '../../..')

function sources(dir: string, pattern: RegExp): { file: string; text: string }[] {
  return readdirSync(dir)
    .filter((name) => pattern.test(name) && !name.endsWith('.test.ts'))
    .map((name) => ({ file: join(dir, name), text: readFileSync(join(dir, name), 'utf-8') }))
}

it('names a chat nowhere in setup code but the resolver', () => {
  const setupCode = [
    ...sources(METHODS_DIR, /^bots-(google-setup|composio).*\.ts$/),
    ...sources(join(MAIN, 'google'), /^google-setup-.*\.ts$/),
    ...sources(join(MAIN, 'composio'), /^composio-setup.*\.ts$/)
  ]
  const naming = setupCode.filter(({ text }) =>
    /sendToChat\(|botHome\(|\.chatSessionId\b|callerBotHome\(/.test(text)
  )
  expect(naming.map(({ file }) => file.slice(MAIN.length))).toEqual([])
})
