import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveOpenCodeGoApiKey } from './opencode-go-api-key-source'

let dir = ''

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

it('reads an OpenCode auth.json saved with a UTF-8 BOM', async () => {
  dir = await mkdtemp(join(tmpdir(), 'opencode-auth-'))
  await mkdir(join(dir, 'opencode'))
  await writeFile(
    join(dir, 'opencode', 'auth.json'),
    '\uFEFF{"opencode-go":{"type":"api","key":"saved-go-key"}}'
  )

  expect(
    await resolveOpenCodeGoApiKey({ backend: 'v1', environment: { XDG_DATA_HOME: dir } })
  ).toEqual({ status: 'found', key: 'saved-go-key', tier: 'opencode-auth-file' })
})

it('never runs a disabled OpenCode CLI but still finds its saved Go key', async () => {
  dir = await mkdtemp(join(tmpdir(), 'opencode-probe-'))
  const bin = join(dir, 'bin')
  await mkdir(bin)
  const win = process.platform === 'win32'
  for (const [agent, version] of [
    ['opencode', '1.3.13'],
    ['opencode2', '2.4.3']
  ]) {
    const script = win
      ? `@echo off\r\nif "%1"=="--version" echo called>"%PROBE_DIR%\\${agent}.ran"\r\necho ${version}\r\n`
      : `#!/bin/sh\n[ "$1" = --version ] && : > "$PROBE_DIR/${agent}.ran"\necho ${version}\n`
    await writeFile(join(bin, win ? `${agent}.cmd` : agent), script, { mode: 0o755 })
  }
  const environment = {
    PATH: bin,
    PATHEXT: '.CMD',
    SystemRoot: process.env.SystemRoot,
    ComSpec: process.env.ComSpec,
    PROBE_DIR: dir,
    XDG_DATA_HOME: dir,
    OPENCODE_AUTH_CONTENT: '{"opencode-go":{"type":"api","key":"v1-key"}}',
    OPENCODE_API_KEY: 'env-key'
  }
  const disabled = new Set(['opencode', 'opencode2'])
  const input = { environment, isAgentEnabled: (agent: string) => !disabled.has(agent) }
  const ranCommands = async () => (await readdir(dir)).filter((name) => name.endsWith('.ran'))
  const authFile = join(dir, 'opencode', 'auth.json')
  await mkdir(join(dir, 'opencode'))
  await writeFile(authFile, '{"opencode-go":{"type":"api","key":"saved-key"}}')
  expect(await resolveOpenCodeGoApiKey(input)).toEqual({
    status: 'found',
    key: 'saved-key',
    tier: 'opencode-auth-file'
  })
  expect(await ranCommands()).toEqual([])
  await rm(authFile)

  disabled.delete('opencode2')
  expect(await resolveOpenCodeGoApiKey(input)).toEqual({
    status: 'found',
    key: 'env-key',
    tier: 'environment'
  })
  expect(await ranCommands()).toEqual(['opencode2.ran'])

  disabled.delete('opencode')
  disabled.add('opencode2')
  expect(await resolveOpenCodeGoApiKey(input)).toEqual({
    status: 'found',
    key: 'v1-key',
    tier: 'opencode-auth-content'
  })
})
