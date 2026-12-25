import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import type * as ProcessHost from '@orca/process-host'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    existsSync: (path: NodeFs.PathLike) => path === '/usr/bin/login' || actual.existsSync(path)
  }
})

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async () => ({ timedOut: false, code: 0, stdout: 'ORCA_LOGIN_PREFLIGHT_OK' })
}))

import { prepareMacosTccLoginShell, wrapShellSpawnForMacosTccAttribution } from './tcc-login-shell'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it.skipIf(!existsSync('/bin/bash')).each([
  { mode: 'login', shellArgs: ['--noprofile'] },
  { mode: 'direct', shellArgs: ['--noprofile', '--rcfile', '/dev/null'] }
])('drops the app bundle identifier in the $mode shell trampoline', async ({ mode, shellArgs }) => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
  vi.stubEnv('ORCA_DISABLE_MACOS_LOGIN_SHELL', undefined)
  await prepareMacosTccLoginShell()

  const inspectShell =
    'printf "%s|%s|%s|" "${__CFBundleIdentifier-UNSET}" "$SHELL" "$ORCA_SENTINEL"; shopt -q login_shell && printf login || printf direct'
  const { file, args } = wrapShellSpawnForMacosTccAttribution(
    '/bin/bash',
    [...shellArgs, '-c', inspectShell],
    { SHELL: '/bin/zsh' }
  )
  expect(file).toBe('/usr/bin/login')
  const [, , trampolineShell, ...trampolineArgs] = args
  expect(
    execFileSync(trampolineShell, trampolineArgs, {
      encoding: 'utf8',
      env: { __CFBundleIdentifier: 'com.stablyai.orca', ORCA_SENTINEL: 'kept' }
    })
  ).toBe(`UNSET|/bin/zsh|kept|${mode}`)
})
