import { execFileSync } from 'node:child_process'
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SCOPE_DEATH_WATCH_SCRIPT } from './daemon-scope-death-watch'
import {
  createTerminalHostScopeController,
  terminalHostOwnerFilePath,
  writeTerminalHostOwnerFile
} from './terminal-host-scope'
import {
  ensureBoundTerminalSlice,
  ensureBoundTerminalSliceAsync,
  resolveTerminalScopes
} from './terminal-scopes'

let shim: string | undefined

function activeBinding(slice: string, scope: string, bindsTo = scope) {
  return {
    code: 0,
    timedOut: false,
    stdout: `Id=${slice}\nBindsTo=${bindsTo}\nActiveState=active\nJob=\n\nId=${scope}\nActiveState=active\nJob=\n`
  }
}

afterEach(() => {
  if (shim) {
    rmSync(shim, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('resolveTerminalScopes', () => {
  it('wraps terminals with the system env, not a shadowing env earlier on PATH', () => {
    shim = mkdtempSync(join(tmpdir(), 'orca-terminal-scopes-'))
    for (const name of ['env', 'systemd-run']) {
      writeFileSync(join(shim, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    }

    const resolved = resolveTerminalScopes({
      env: { PATH: `${shim}:/usr/bin:/bin` },
      platform: 'linux',
      daemonScope: 'orca-daemon-test.scope',
      unifiedCgroup: () => true,
      run: (program) => ({
        code: 0,
        timedOut: false,
        stdout: program === 'busctl' ? '' : '0::/user.slice/orca_ptys_x.slice/run-1.scope\n'
      })
    })

    expect(resolved.scopes).toMatchObject({ on: { envBinary: '/usr/bin/env' } })
  })

  it('reuses an already-loaded slice only when BindsTo matches and never stops a reused slice on probe failure', () => {
    const reused = ensureBoundTerminalSlice(
      'orca_ptys_host1.slice',
      'orca-terminal-host-1.scope',
      {},
      (program) => {
        if (program === 'busctl') {
          return { code: 1, timedOut: false, stdout: '' }
        }
        return activeBinding('orca_ptys_host1.slice', 'orca-terminal-host-1.scope')
      }
    )
    expect(reused).toEqual({ ok: true, created: false })

    const mismatched = ensureBoundTerminalSlice(
      'orca_ptys_host1.slice',
      'orca-terminal-host-1.scope',
      {},
      (program) =>
        program === 'busctl'
          ? { code: 1, timedOut: false, stdout: '' }
          : activeBinding(
              'orca_ptys_host1.slice',
              'orca-terminal-host-1.scope',
              'orca-daemon-other.scope'
            )
    )
    expect(mismatched).toEqual({ ok: false, timedOut: false })

    const stoppedSlices: string[] = []
    const failedProbe = resolveTerminalScopes({
      env: { PATH: '/usr/bin:/bin' },
      platform: 'linux',
      daemonScope: 'orca-daemon-reused.scope',
      unifiedCgroup: () => true,
      findExecutable: (name) => `/usr/bin/${name}`,
      run: (program, args) => {
        if (program === 'busctl') {
          return { code: 1, timedOut: false, stdout: '' }
        }
        if (program === 'systemctl' && args.includes('show')) {
          return activeBinding('orca_ptys_orca_daemon_reused.slice', 'orca-daemon-reused.scope')
        }
        if (program === 'systemctl' && args.includes('stop')) {
          stoppedSlices.push(args.at(-1) ?? '')
          return { code: 0, timedOut: false, stdout: '' }
        }
        if (args.includes('--help')) {
          return { code: 0, timedOut: false, stdout: '' }
        }
        return { code: 1, timedOut: false, stdout: '' }
      }
    })
    expect(failedProbe.scopes).toEqual({ off: 'slice_unavailable' })
    expect(stoppedSlices).toEqual([])
  })

  it('ensureBoundTerminalSliceAsync creates, reuses matching BindsTo, and surfaces timeouts asynchronously', async () => {
    const created = await ensureBoundTerminalSliceAsync(
      'orca_ptys_host2.slice',
      'orca-terminal-host-2.scope',
      {},
      async () => ({ code: 0, timedOut: false, stdout: '' })
    )
    expect(created).toEqual({ ok: true, created: true })

    const reused = await ensureBoundTerminalSliceAsync(
      'orca_ptys_host2.slice',
      'orca-terminal-host-2.scope',
      {},
      async (program) =>
        program === 'busctl'
          ? { code: 1, timedOut: false, stdout: '' }
          : activeBinding('orca_ptys_host2.slice', 'orca-terminal-host-2.scope')
    )
    expect(reused).toEqual({ ok: true, created: false })

    const timedOut = await ensureBoundTerminalSliceAsync(
      'orca_ptys_host2.slice',
      'orca-terminal-host-2.scope',
      {},
      async () => ({ code: null, timedOut: true, stdout: '' })
    )
    expect(timedOut).toEqual({ ok: false, timedOut: true })
  })

  it.each([
    ['host stop queued', 'active', '123', 'active', ''],
    ['slice stop queued', 'active', '', 'active', '124'],
    ['deactivating host', 'deactivating', '', 'active', ''],
    ['deactivating slice', 'active', '', 'deactivating', '']
  ])(
    'refuses a matching terminal slice with a %s',
    async (_, hostState, hostJob, sliceState, sliceJob) => {
      const stdout = `Id=orca_ptys_host2.slice
BindsTo=orca-terminal-host-2.scope
ActiveState=${sliceState}
Job=${sliceJob}

Id=orca-terminal-host-2.scope
ActiveState=${hostState}
Job=${hostJob}
`
      const result = await ensureBoundTerminalSliceAsync(
        'orca_ptys_host2.slice',
        'orca-terminal-host-2.scope',
        {},
        async (program) =>
          program === 'busctl'
            ? { code: 1, timedOut: false, stdout: '' }
            : { code: 0, timedOut: false, stdout }
      )
      expect(result).toEqual({ ok: false, timedOut: false })
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'rejects a host after the watcher reads the previous owner but before systemd sees a job',
    async () => {
      shim = mkdtempSync(join(tmpdir(), 'orca-stop-pending-'))
      const ownerFilePath = terminalHostOwnerFilePath(shim)
      const scope = 'orca-terminal-host-old.scope'
      await writeTerminalHostOwnerFile(ownerFilePath, 'orca-daemon-old.scope', scope)
      linkSync(ownerFilePath, `${ownerFilePath}.stopping.orca-daemon-old.scope`)
      const controller = createTerminalHostScopeController({
        daemonScope: 'orca-daemon-new.scope',
        ownerFilePath,
        readScopeUnit: async () => scope,
        run: async () => activeBinding('orca_ptys_orca_terminal_host_old.slice', scope),
        setSliceHost: () => {},
        log: () => {}
      })
      expect(await controller.claimExistingHost(4242, Promise.resolve())).toBe(false)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'death watch stops the host scope only when the owner file names its own daemon scope',
    async () => {
      shim = mkdtempSync(join(tmpdir(), 'orca-death-watch-owner-'))
      const callsFile = join(shim, 'systemctl-calls.txt')
      const cgroupFile = join(shim, 'self-cgroup')
      const ownerFile = join(shim, 'pty-host-v1.owner')
      const ownScope = 'orca-daemon-old.scope'
      const otherScope = 'orca-daemon-new.scope'
      const hostScope = 'orca-terminal-host-h1.scope'

      writeFileSync(cgroupFile, `0::/user.slice/${ownScope}\n`)
      writeFileSync(
        join(shim, 'systemctl'),
        `#!/bin/sh\nprintf '%s\\n' "$*" >> "${callsFile}"\nexit 0\n`,
        { mode: 0o755 }
      )
      const script = SCOPE_DEATH_WATCH_SCRIPT.replace('/proc/self/cgroup', cgroupFile)
      const runWatch = () => {
        writeFileSync(callsFile, '')
        execFileSync(
          '/bin/sh',
          ['-c', script, 'orca-daemon-scope-watch', '999999999', ownScope, ownerFile],
          { input: '', env: { PATH: `${shim}:/usr/bin:/bin` } }
        )
        return readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean)
      }

      await writeTerminalHostOwnerFile(ownerFile, otherScope, hostScope)
      expect(runWatch()).toEqual([`--user --no-block stop ${ownScope}`])

      await writeTerminalHostOwnerFile(ownerFile, ownScope, hostScope)
      expect(runWatch()).toEqual([
        `--user --no-block stop ${hostScope}`,
        `--user --no-block stop ${ownScope}`
      ])

      const sliceCalls: (string | null)[] = []
      const logs: string[] = []
      const ctrl = createTerminalHostScopeController({
        daemonScope: ownScope,
        ownerFilePath: '/dev/null/pty-host-v1.owner',
        setSliceHost: (scope) => {
          sliceCalls.push(scope)
        },
        log: (event) => {
          logs.push(event)
        },
        readScopeUnit: async () => hostScope
      })
      await expect(ctrl.onControllerChange({ hostPid: 4242, commitOwner: true })).rejects.toThrow()
      expect(sliceCalls).toEqual([])
      expect(logs).toContain('terminal-host-owner-write-error')
    }
  )
})

describe('cross-platform terminal host owner tracking', () => {
  it('tracks daemon ownerId round-trip when daemonScope is null (Windows/macOS)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-host-owner-id-'))
    try {
      const ownerFile = terminalHostOwnerFilePath(dir)
      const noop = () => {}
      const readNone = async () => null

      const daemonA = createTerminalHostScopeController({
        daemonScope: null,
        ownerId: 'nonce-a',
        ownerFilePath: ownerFile,
        setSliceHost: noop,
        log: noop,
        readScopeUnit: readNone
      })
      const daemonB = createTerminalHostScopeController({
        daemonScope: null,
        ownerId: 'nonce-b',
        ownerFilePath: ownerFile,
        setSliceHost: noop,
        log: noop,
        readScopeUnit: readNone
      })

      await daemonA.onControllerChange({ hostPid: 7777, commitOwner: true })
      expect(await daemonA.isOwnedByAnotherDaemon()).toBe(false)
      expect(await daemonB.isOwnedByAnotherDaemon()).toBe(true)

      await daemonB.onControllerChange({ hostPid: 7777, commitOwner: false })
      await daemonB.commitHostOwnership()
      expect(await daemonA.isOwnedByAnotherDaemon()).toBe(true)
      expect(await daemonB.isOwnedByAnotherDaemon()).toBe(false)

      // Daemon A releasing must not unlink Daemon B's owner record.
      await daemonA.onControllerChange({ hostPid: null, cleanRelease: true })
      expect(await daemonA.isOwnedByAnotherDaemon()).toBe(true)
      expect(await daemonB.isOwnedByAnotherDaemon()).toBe(false)

      await daemonB.onControllerChange({ hostPid: null, cleanRelease: true })
      expect(await daemonA.isOwnedByAnotherDaemon()).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
