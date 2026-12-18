import type * as ProcessHost from '@topo/process-host'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runProcess } = vi.hoisted(() => ({ runProcess: vi.fn() }))

vi.mock('@topo/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess
}))

import { invalidateSystemPackages, systemPackageFor } from './agent-cli-system-package'

// Guards STA-29749 (introduced by #71340): Linux system package checks must skip non-system paths
// such as /usr/local global npm installs and must never spawn package managers absent from PATH.
describe.skipIf(process.platform === 'win32')('Linux system package probe perf contract', () => {
  const originalPath = process.env.PATH
  let fakeBin: string

  beforeEach(async () => {
    runProcess.mockReset()
    runProcess.mockResolvedValue({ code: 1, stdout: '', stderr: '', timedOut: false })
    invalidateSystemPackages()
    fakeBin = await mkdtemp(join(tmpdir(), 'agent-cli-syspkg-perf-'))
    // Simulate a Debian/Ubuntu host: dpkg-query + apt-cache exist, plus an orphaned rpm without dnf.
    await mkdir(fakeBin, { recursive: true })
    await writeFile(join(fakeBin, 'dpkg-query'), '#!/bin/sh\n', { mode: 0o755 })
    await writeFile(join(fakeBin, 'apt-cache'), '#!/bin/sh\n', { mode: 0o755 })
    await writeFile(join(fakeBin, 'rpm'), '#!/bin/sh\n', { mode: 0o755 })
    process.env.PATH = fakeBin
  })

  afterEach(async () => {
    if (originalPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = originalPath
    }
    invalidateSystemPackages()
    await rm(fakeBin, { recursive: true, force: true })
  })

  it('spawns zero package manager probes for paths under /usr/local', async () => {
    // Use real existing /usr/local paths so stat() succeeds and pre-fix code would probe all 4 managers.
    const localPaths = ['/usr/local/bin', '/usr/local/lib', '/usr/local/share']
    const results = await Promise.all(localPaths.map((p) => systemPackageFor(p, 'linux')))
    expect(results).toEqual([null, null, null])
    expect(runProcess).toHaveBeenCalledTimes(0)
  })

  it('probes only package managers present on PATH and skips absent or incomplete managers', async () => {
    const APT_POLICY = `shared-cli:
  Installed: 2.1.10-1
  Candidate: 2.1.20-1
  Version table:
     2.1.20-1 500
        500 https://example.test/apt stable/main amd64 Packages
 *** 2.1.10-1 500
        100 /var/lib/dpkg/status
`
    runProcess.mockImplementation(
      async ({ program, args }: { program: string; args: string[] }) => {
        if (program.endsWith('dpkg-query')) {
          const target = args[1]
          if (target === '/usr/bin/env' || target === '/usr/bin/true') {
            return { code: 0, stdout: `shared-cli: ${target}\n`, stderr: '', timedOut: false }
          }
          return { code: 1, stdout: '', stderr: 'no path found', timedOut: false }
        }
        if (program.endsWith('apt-cache')) {
          return { code: 0, stdout: APT_POLICY, stderr: '', timedOut: false }
        }
        return { code: 1, stdout: '', stderr: 'ENOENT', timedOut: false }
      }
    )

    const systemPaths = ['/usr/bin/env', '/usr/bin/true', '/usr/bin/false']
    const results = await Promise.all(systemPaths.map((p) => systemPackageFor(p, 'linux')))
    expect(results[0]).toMatchObject({ installedVersion: '2.1.10', candidateVersion: '2.1.20' })
    expect(results[1]).toMatchObject({ installedVersion: '2.1.10', candidateVersion: '2.1.20' })
    expect(results[2]).toBeNull()

    const calledPrograms = runProcess.mock.calls.map(([input]) => String(input.program))
    expect(calledPrograms.some((p) => /(?:^|\/)(?:pacman|rpm|dnf|apk)$/.test(p))).toBe(false)
    expect(calledPrograms.filter((p) => p.endsWith('dpkg-query'))).toHaveLength(3)
    expect(calledPrograms.filter((p) => p.endsWith('apt-cache'))).toHaveLength(2)
  })

  it('does not let a lookup after invalidation join a stale in-flight offer query', async () => {
    let policyCall = 0
    const firstOffer = Promise.withResolvers<void>()
    const policy = (installed: string, candidate: string) => `claude-code:
  Installed: ${installed}-1
  Candidate: ${candidate}-1
  Version table:
     ${candidate}-1 500
        500 https://example.test/apt stable/main amd64 Packages
 *** ${installed}-1 500
        100 /var/lib/dpkg/status
`
    runProcess.mockImplementation(
      async ({ program, args }: { program: string; args: string[] }) => {
        if (program.endsWith('dpkg-query')) {
          return { code: 0, stdout: `claude-code: ${args[1]}\n`, stderr: '', timedOut: false }
        }
        if (program.endsWith('apt-cache')) {
          policyCall += 1
          if (policyCall === 1) {
            await firstOffer.promise
            return { code: 0, stdout: policy('2.1.10', '2.1.20'), stderr: '', timedOut: false }
          }
          return { code: 0, stdout: policy('2.1.20', '2.1.20'), stderr: '', timedOut: false }
        }
        return { code: 1, stdout: '', stderr: '', timedOut: false }
      }
    )

    const inFlight = systemPackageFor('/usr/bin/env', 'linux')
    await vi.waitFor(() => expect(policyCall).toBe(1))
    invalidateSystemPackages()
    // A second file starting after invalidation must fetch the fresh offer rather than joining the older in-flight query.
    expect(await systemPackageFor('/usr/bin/true', 'linux')).toMatchObject({
      installedVersion: '2.1.20',
      candidateVersion: '2.1.20'
    })

    firstOffer.resolve()
    expect(await inFlight).toMatchObject({ installedVersion: '2.1.10', candidateVersion: '2.1.20' })
    expect(await systemPackageFor('/usr/bin/env', 'linux')).toMatchObject({
      installedVersion: '2.1.20',
      candidateVersion: '2.1.20'
    })
  })
})
