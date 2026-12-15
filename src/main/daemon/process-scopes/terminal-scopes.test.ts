import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    const calls: string[][] = []
    const reused = ensureBoundTerminalSlice(
      'orca_ptys_host1.slice',
      'orca-terminal-host-1.scope',
      {},
      (program, args) => {
        calls.push([program, ...args])
        if (program === 'busctl') {
          return { code: 1, timedOut: false, stdout: '' }
        }
        return { code: 0, timedOut: false, stdout: 'BindsTo=orca-terminal-host-1.scope\n' }
      }
    )
    expect(reused).toEqual({ ok: true, created: false })
    expect(calls.map((c) => c[0])).toEqual(['busctl', 'systemctl'])

    const mismatched = ensureBoundTerminalSlice(
      'orca_ptys_host1.slice',
      'orca-terminal-host-1.scope',
      {},
      (program) =>
        program === 'busctl'
          ? { code: 1, timedOut: false, stdout: '' }
          : { code: 0, timedOut: false, stdout: 'BindsTo=orca-daemon-other.scope\n' }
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
          return { code: 0, timedOut: false, stdout: 'BindsTo=orca-daemon-reused.scope\n' }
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
          : { code: 0, timedOut: false, stdout: 'BindsTo=orca-terminal-host-2.scope\n' }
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

describe.skipIf(process.platform !== 'linux')('replacement daemon after a crashed owner', () => {
  it('never binds terminals to a host scope the dead owner death-watch is stopping', async () => {
    shim = mkdtempSync(join(tmpdir(), 'orca-host-stop-wait-'))
    const deadScope = 'orca-daemon-dead.scope'
    const hostScope = 'orca-terminal-host-old.scope'
    const ownerFile = terminalHostOwnerFilePath(shim)
    const callsFile = join(shim, 'calls')
    // The host scope reports a queued stop twice, then is gone; the dead owner's scope is already gone.
    writeFileSync(
      join(shim, 'systemctl'),
      `#!/bin/sh\necho "$7" >> ${callsFile}\ncase "$7" in\n  ${hostScope}) [ "$(grep -c ${hostScope} ${callsFile})" -le 2 ] && printf 'ActiveState=active\\nJob=7\\n' || echo ActiveState=inactive ;;\n  *) echo ActiveState=inactive ;;\nesac\n`,
      { mode: 0o755 }
    )
    const previousPath = process.env.PATH
    process.env.PATH = `${shim}:${previousPath}`
    try {
      await writeTerminalHostOwnerFile(ownerFile, deadScope, hostScope)
      const sliceCalls: (string | null)[] = []
      const ctrl = createTerminalHostScopeController({
        daemonScope: 'orca-daemon-new.scope',
        ownerFilePath: ownerFile,
        setSliceHost: (scope) => {
          sliceCalls.push(scope)
        },
        log: () => {},
        readScopeUnit: async () => hostScope
      })

      // True tells the backend to launch a fresh host instead of using the stopped one.
      expect(await ctrl.onControllerChange({ hostPid: 4242, commitOwner: true })).toBe(true)
      expect(sliceCalls).toEqual([null])
      expect(readFileSync(callsFile, 'utf8').trim().split('\n')).toEqual([
        deadScope,
        hostScope,
        hostScope,
        hostScope
      ])
    } finally {
      process.env.PATH = previousPath
    }
  })

  it('launches a fresh host when the dead owner death-watch already stopped it', async () => {
    shim = mkdtempSync(join(tmpdir(), 'orca-host-stop-wait-'))
    const ownerFile = terminalHostOwnerFilePath(shim)
    writeFileSync(join(shim, 'systemctl'), '#!/bin/sh\necho ActiveState=inactive\n', {
      mode: 0o755
    })
    const previousPath = process.env.PATH
    process.env.PATH = `${shim}:${previousPath}`
    try {
      await writeTerminalHostOwnerFile(
        ownerFile,
        'orca-daemon-dead.scope',
        'orca-terminal-host-old.scope'
      )
      const sliceCalls: (string | null)[] = []
      const ctrl = createTerminalHostScopeController({
        daemonScope: 'orca-daemon-new.scope',
        ownerFilePath: ownerFile,
        setSliceHost: (scope) => {
          sliceCalls.push(scope)
        },
        log: () => {},
        readScopeUnit: async () => 'orca-terminal-host-old.scope'
      })

      expect(await ctrl.onControllerChange({ hostPid: 4242, commitOwner: true })).toBe(true)
      expect(sliceCalls).toEqual([null])
    } finally {
      process.env.PATH = previousPath
    }
  })
})
