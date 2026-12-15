// Every Google and Composio setup card and turn finds its chat through bots-setup-home.ts: each entry
// point that starts a setup or acts on one goes through it, and nothing else in setup code names a chat.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ALL_RPC_METHODS } from './rpc-method-registry'

const METHODS_DIR = import.meta.dirname
const MAIN = join(METHODS_DIR, '../../..')

/** Each setup entry point, and the resolver call its handler makes. */
const SETUP_ENTRY_POINTS: Record<string, string> = {
  'bots.googleSetup.start': 'callerSetupHome(',
  'bots.googleSetup.write': 'startedIn(',
  'bots.googleSetup.answer': 'requireSetupCaller(',
  'bots.googleSetup.importHostKey': 'requireSetupCaller(',
  'bots.googleSetup.read': 'withBlocker(',
  'bots.composio.startSetup': 'startComposioSetupHome(',
  'bots.composio.setup': 'startComposioSetupHome(',
  'bots.composio.events': 'startComposioSetupHome(',
  'bots.composio.setKey': 'requireSetupCaller(',
  'bots.composio.declineKey': 'requireSetupCaller(',
  'bots.composio.connect': 'requireSetupCaller(',
  'bots.composio.setUpEvents': 'requireSetupCaller(',
  'bots.composio.eventsByHand': 'requireSetupCaller('
}
/** Setup-family methods that post no setup card or turn. */
const POSTS_NOTHING = new Set([
  'bots.composio.add',
  'bots.composio.app',
  'bots.composio.apps',
  'bots.composio.cancelConnect',
  'bots.composio.checkLimit',
  'bots.composio.connections',
  'bots.composio.disconnect',
  'bots.composio.eventsStatus',
  'bots.composio.key',
  'bots.composio.remove',
  'bots.composio.removeKey',
  'bots.composio.status'
])

function sources(dir: string, pattern: RegExp): { file: string; text: string }[] {
  return readdirSync(dir)
    .filter((name) => pattern.test(name) && !name.endsWith('.test.ts'))
    .map((name) => ({ file: join(dir, name), text: readFileSync(join(dir, name), 'utf-8') }))
}

const METHOD_FILES = sources(METHODS_DIR, /^bots-(google-setup|composio).*\.ts$/)

function handlerOf(method: string): string {
  for (const { text } of METHOD_FILES) {
    const at = text.indexOf(`name: '${method}'`)
    if (at !== -1) {
      const next = text.indexOf('defineMethod(', at)
      return text.slice(at, next === -1 ? undefined : next)
    }
  }
  throw new Error(`no handler for ${method}`)
}

it('lists every setup method as an entry point or one that posts nothing', () => {
  const family = ALL_RPC_METHODS.map((method) => method.name).filter((name) =>
    /^bots\.(googleSetup|composio)\./.test(name)
  )
  expect(
    family.filter((name) => !(name in SETUP_ENTRY_POINTS) === !POSTS_NOTHING.has(name))
  ).toEqual([])
})

it('finds every entry point’s Home through the one resolver', () => {
  for (const [method, resolver] of Object.entries(SETUP_ENTRY_POINTS)) {
    expect([method, handlerOf(method).includes(resolver)]).toEqual([method, true])
  }
})

it('names a chat nowhere in setup code but the resolver', () => {
  const setupCode = [
    ...METHOD_FILES,
    ...sources(join(MAIN, 'google'), /^google-setup-.*\.ts$/),
    ...sources(join(MAIN, 'composio'), /^composio-setup.*\.ts$/)
  ]
  const naming = setupCode.filter(({ text }) =>
    /sendToChat\(|botHome\(|\.chatSessionId\b|callerBotHome\(/.test(text)
  )
  expect(naming.map(({ file }) => file.slice(MAIN.length))).toEqual([])
})
