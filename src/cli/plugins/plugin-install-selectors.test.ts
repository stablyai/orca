import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMMAND_SPECS } from '../specs/index'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { PLUGIN_INSTALL_HANDLERS } from './plugin-install'

let cwd: string

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'orca-plugin-install-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(cwd, { recursive: true, force: true })
})

async function runHandler(command: string, argv: string[], result: unknown): Promise<unknown> {
  const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
  const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
  const call = vi.fn().mockResolvedValue({ result })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plugin install handlers only call client.call and read isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  const ctx: HandlerContext = { flags: parsed.flags, client, cwd, json: true, rawArgs: argv }
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  await PLUGIN_INSTALL_HANDLERS[command](ctx)
  return call.mock.calls[0]?.[1]
}

function install(argv: string[]): Promise<unknown> {
  return runHandler('plugin install', argv, {
    pluginKey: 'acme.notes',
    version: '1.0.0',
    previousVersion: null,
    approval: 'kept',
    source: { kind: 'local-path', path: cwd }
  })
}

function catalogAdd(argv: string[]): Promise<unknown> {
  return runHandler('plugin catalog add', argv, { added: true, catalog: {} })
}

describe('plugin install selectors', () => {
  it.each([
    [['acme.notes', '--ref', 'v1.0.0'], /--ref/],
    [['.', '--ref', 'v1.0.0'], /--ref/],
    [['.', '--catalog', 'community'], /--catalog/],
    [['acme/notes', '--ref'], /--ref/],
    [['acme/notes', '--ref='], /--ref/],
    [['acme.notes', '--catalog'], /--catalog/],
    [['acme.notes', '--catalog= '], /--catalog/],
    [['https://github.com/acme/notes/releases/tag/v1.4.0', '--ref', 'v2.0.0'], /version once/]
  ])('rejects %j before installing', async (args, message) => {
    await expect(install(['plugin', 'install', ...args])).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(message)
    })
  })

  it.each([
    [['acme/notes', '--ref', 'v1.0.0'], { kind: 'git', input: 'acme/notes#v1.0.0' }],
    [
      ['acme.notes', '--catalog', 'community'],
      { kind: 'catalog', pluginKey: 'acme.notes', catalog: 'community' }
    ]
  ])('keeps %j', async (args, source) => {
    expect(await install(['plugin', 'install', ...args])).toMatchObject({ source })
  })
})

describe('plugin catalog add selectors', () => {
  it.each(['--ref', '--ref=', '--ref= '])('rejects %j before adding a catalog', async (flag) => {
    await expect(
      catalogAdd(['plugin', 'catalog', 'add', 'acme/orca-catalog', flag])
    ).rejects.toMatchObject({ code: 'invalid_argument', message: 'Missing value for --ref' })
  })

  it.each([
    [['--ref', 'release'], 'release'],
    [[], undefined]
  ])('keeps %j', async (flags, ref) => {
    expect(
      await catalogAdd(['plugin', 'catalog', 'add', 'acme/orca-catalog', ...flags])
    ).toMatchObject({ input: 'acme/orca-catalog', ref })
  })
})
