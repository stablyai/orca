import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { dshDesktopProviderArgs } from './dsh-desktop-provider-patch'

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

const EXPRESSION = { $ref: '#/$defs/loaderExpression' }
const PROTOCOLS = ['openai-completions', 'anthropic-messages'].map((name) => ({
  const: name,
  not: { type: 'null' }
}))
const PROFILE = {
  type: ['object', 'null'],
  properties: { api: { anyOf: [{ anyOf: PROTOCOLS }, { type: 'null' }, EXPRESSION] } }
}
const SCHEMA_DUMP = JSON.stringify({
  $defs: {
    config3: {
      type: 'object',
      properties: {
        providers: { type: 'object', additionalProperties: { anyOf: [PROFILE, EXPRESSION] } }
      }
    },
    loaderExpression: {
      type: 'object',
      properties: { __jsExpr: { type: 'string' } },
      required: ['__jsExpr']
    }
  },
  'x-cordis': {
    complete: false,
    entries: [{ id: 'llm-pi-ai', status: 'schema', configRef: '#/$defs/config3' }]
  }
})

/** A DSH home plus a CLI that prints `dump` or, as DSH 0.3 does, its schema with exit code 1. */
function dshHome(dump: string) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-providers-'))
  folders.push(root)
  const cli = join(root, 'dsh.mjs')
  const runs = join(root, 'runs')
  writeFileSync(runs, '')
  writeFileSync(
    cli,
    `import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(runs)}, process.argv.slice(2).join(' ') + '\\n')
const schema = process.argv.includes('--dump-config-schema')
process.stdout.write(schema ? ${JSON.stringify(SCHEMA_DUMP)} : ${JSON.stringify(dump)})
if (schema) process.exitCode = 1`
  )
  const write = (profile: string, text: string): void => {
    mkdirSync(join(root, 'profiles', profile), { recursive: true })
    writeFileSync(join(root, 'profiles', profile, 'cordis.patch.yml'), text)
  }
  return {
    write,
    runs: () => readFileSync(runs, 'utf8'),
    patch: async () => {
      const args = await dshDesktopProviderArgs(
        root,
        { command: process.execPath, prefixArgs: [cli] },
        ['--profile', 'acp'],
        { DSH_HOME: root }
      )
      return args.length === 0 ? null : readFileSync(args[1], 'utf8')
    }
  }
}

const ACP_DUMP = `- id: llm-pi-ai
  config:
    providers:
      shared: { displayName: ACP }
    option: !!js someExpression()
`

it('adds only Desktop routes that ACP lacks and the CLI accepts, with their values verbatim', async () => {
  const home = dshHome(ACP_DUMP)
  home.write(
    'desktop',
    `- id: sandbox
  disabled: true
- id: llm-pi-ai
  config:
    providers:
      shared: { displayName: Desktop }
      azure: { api: openai-completions, apiVersion: 2024-10-21, baseURL: !!js process.env.BASE }
      dynamic: { api: !!js process.env.API }
      gem: { api: google-generative-ai }
`
  )
  const expected = `- "id": "llm-pi-ai"
  "config":
    "providers":
      "shared":
        "displayName": "ACP"
      "azure":
        "api": "openai-completions"
        "apiVersion": "2024-10-21"
        "baseURL": !!js "process.env.BASE"
      "dynamic":
        "api": !!js "process.env.API"
    "option": !!js "someExpression()"
`
  expect(await Promise.all([home.patch(), home.patch()])).toEqual([expected, expected])
  const firstRuns = '--profile acp --dump-config\n--profile acp --dump-config-schema\n'
  expect(home.runs()).toBe(firstRuns)

  home.write('acp', '[]')
  expect(await home.patch()).toBe(expected)
  expect(home.runs()).toBe(`${firstRuns}--profile acp --dump-config\n`)
})

it('never runs DSH when Desktop enables no provider', async () => {
  const home = dshHome(ACP_DUMP)
  expect(await home.patch()).toBeNull()
  home.write('desktop', '- { id: llm-pi-ai, disabled: true, config: { providers: { a: {} } } }')
  expect(await home.patch()).toBeNull()
  expect(home.runs()).toBe('')
})

it('launches without Desktop routes when the ACP configuration cannot be read', async () => {
  const home = dshHome('not: [a list')
  home.write('desktop', '- { id: llm-pi-ai, config: { providers: { a: {} } } }')
  expect(await home.patch()).toBeNull()
})
