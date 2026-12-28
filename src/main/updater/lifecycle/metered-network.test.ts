import { expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { isMeteredNetwork, METERED_NETWORK_PROBE_TIMEOUT_MS } from './metered-network'

const ok = (stdout: string) => Promise.resolve({ code: 0, stdout, timedOut: false })

it('classifies Windows WinRT connection cost and fails open on errors or timeout', async () => {
  const specs: ProcessSpec[] = []
  const run = (stdout: string) => (spec: ProcessSpec) => (specs.push(spec), ok(stdout))
  const env = { SystemRoot: 'C:\\Windows' }
  const cases: [string, boolean][] = [
    ['Fixed False False\r\n', true],
    ['Variable False False\n', true],
    ['Unrestricted True False\n', true],
    ['Unrestricted False True\n', true],
    ['Unrestricted False False\n', false],
    ['', false]
  ]
  for (const [stdout, expected] of cases) {
    expect(await isMeteredNetwork({ platform: 'win32', env, run: run(stdout) })).toBe(expected)
  }
  expect(specs[0]).toMatchObject({
    program: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    timeoutMs: METERED_NETWORK_PROBE_TIMEOUT_MS
  })
  expect(specs[0]?.args?.slice(0, 4)).toEqual([
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Command'
  ])
  const failOpen = await Promise.all([
    isMeteredNetwork({
      platform: 'win32',
      env,
      run: () => Promise.resolve({ code: 0, stdout: 'Fixed False False', timedOut: true })
    }),
    isMeteredNetwork({
      platform: 'win32',
      env,
      run: () => Promise.resolve({ code: 1, stdout: 'Fixed False False', timedOut: false })
    }),
    isMeteredNetwork({
      platform: 'win32',
      env,
      run: () => Promise.reject(new Error('ENOENT'))
    })
  ])
  expect(failOpen).toEqual([false, false, false])
})

it('classifies Linux NetworkManager metered enum via trusted system paths and skips probing on macOS', async () => {
  const specs: ProcessSpec[] = []
  const hasUsrBin = (filePath: string) => filePath === '/usr/bin/busctl'
  const cases: [string, boolean][] = [
    ['u 1\n', true],
    ['u 3\n', true],
    ['u 0\n', false],
    ['u 2\n', false],
    ['u 4\n', false],
    ['', false]
  ]
  for (const [stdout, expected] of cases) {
    const got = await isMeteredNetwork({
      platform: 'linux',
      env: { PATH: '/tmp/untrusted:/usr/local/bin' },
      exists: hasUsrBin,
      run: (spec) => (specs.push(spec), ok(stdout))
    })
    expect(got).toBe(expected)
  }
  expect(specs[0]).toMatchObject({
    program: '/usr/bin/busctl',
    args: [
      'get-property',
      'org.freedesktop.NetworkManager',
      '/org/freedesktop/NetworkManager',
      'org.freedesktop.NetworkManager',
      'Metered'
    ],
    timeoutMs: METERED_NETWORK_PROBE_TIMEOUT_MS
  })
  // Falls back to /bin/busctl when /usr/bin/busctl is absent.
  const binSpecs: ProcessSpec[] = []
  expect(
    await isMeteredNetwork({
      platform: 'linux',
      exists: (filePath) => filePath === '/bin/busctl',
      run: (spec) => (binSpecs.push(spec), ok('u 1\n'))
    })
  ).toBe(true)
  expect(binSpecs[0]?.program).toBe('/bin/busctl')
  // Fails open without spawning when neither trusted system busctl path exists.
  const absentRun = vi.fn()
  expect(await isMeteredNetwork({ platform: 'linux', exists: () => false, run: absentRun })).toBe(
    false
  )
  expect(absentRun).not.toHaveBeenCalled()
  expect(
    await isMeteredNetwork({
      platform: 'linux',
      exists: hasUsrBin,
      run: () => Promise.reject(new Error('ENOENT'))
    })
  ).toBe(false)
  const darwinRun = vi.fn()
  expect(await isMeteredNetwork({ platform: 'darwin', run: darwinRun })).toBe(false)
  expect(darwinRun).not.toHaveBeenCalled()
})
