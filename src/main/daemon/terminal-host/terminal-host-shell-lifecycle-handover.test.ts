import { existsSync } from 'node:fs'
import { readFile, writeFile, rename, rm, symlink, chmod } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as stateFiles from '../../managed-shell-lifecycle-state-file'
import { createShellLifecycleHandoverFixture } from './terminal-host-shell-lifecycle-handover.fixture'
import {
  exportTerminalHostHandover,
  detachTerminalHostSessionsForHandover
} from './terminal-host-handover'
import { exportPreparedRecord, preparedSessions } from './terminal-host-handover-ownership'

const controllers: { current: unknown; receiver: unknown; adopted: boolean } = vi.hoisted(() => ({
  current: undefined,
  receiver: undefined,
  adopted: false
}))
vi.mock('../../pty/rust-pty-host/pty-backend', () => ({
  commitDetachedRustPtyHostOwnership: async () => {},
  getActiveRustPtyHostClient: () => controllers.current,
  adoptSharedRustPtyHostClient: async () => {
    controllers.adopted = true
    return controllers.receiver
  }
}))

async function readBundle(path: string) {
  const [header, ...sessions] = (await readFile(path, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  return { ...header, sessions }
}
function writeBundle(
  path: string,
  { sessions, ...header }: Awaited<ReturnType<typeof readBundle>>
) {
  return writeFile(path, [header, ...sessions].map((item) => JSON.stringify(item)).join('\n'))
}
const fixture = (bound = true) => createShellLifecycleHandoverFixture(controllers, bound)

describe.skipIf(process.platform === 'win32')('private lifecycle handover', () => {
  it.each([false, true])('keeps visible output after split framing (gap=%s)', async (gap) => {
    const f = await fixture()
    try {
      let oldOutput = '',
        newOutput = ''
      f.oldSession.attachClient({
        onData(data) {
          oldOutput += data
        },
        onExit() {}
      })
      await writeFile(f.path!, `${f.binding};1;prompt\n`)
      f.oldPty.handleData(f.oldPty.pid, Buffer.from(`${f.frame(1)}OLD_VISIBLE`))
      await vi.waitFor(() => expect(oldOutput).toContain('OLD_VISIBLE'))
      expect(oldOutput).not.toContain(f.binding)
      const next = f.frame(2)
      f.oldPty.handleData(f.oldPty.pid, Buffer.from(next.slice(0, 35)))
      const bundle = await f.export()
      const version = (await readBundle(bundle)).version
      if (gap) {
        f.receiver.resumeStream = async (_timeout, onGap) => {
          onGap?.(1)
        }
      }
      await f.import(bundle)
      const adopted = f.newAccess.sessions.get(f.oldSession.sessionId)!
      adopted.attachClient({
        onData(data) {
          newOutput += data
        },
        onExit() {}
      })
      expect(await adopted.shellLifecycle.observe('no-children')).toMatchObject({
        phase: 'unknown'
      })
      detachTerminalHostSessionsForHandover(f.oldAccess)
      await writeFile(f.path!, `${f.binding};2;prompt\n`)
      f.newPty.handleData(
        f.newPty.pid,
        Buffer.from(gap ? 'NEW_VISIBLE' : `${next.slice(35)}NEW_VISIBLE`)
      )
      await vi.waitFor(() => expect(newOutput).toContain('NEW_VISIBLE'))
      expect(newOutput).toBe('NEW_VISIBLE')
      expect(newOutput).not.toContain(f.binding)
      expect(newOutput).not.toContain('orca-shell-lifecycle;')
      expect(await adopted.shellLifecycle.observe('no-children')).toMatchObject({
        phase: gap ? 'unknown' : 'prompt'
      })
      expect(version).toBe(3)
    } finally {
      await f.dispose()
    }
  })

  it('carries pending gap framing in version3 and filters its continuation', async () => {
    const f = await fixture()
    try {
      f.oldSession.shellLifecycle.invalidateOutputGap()
      f.oldPty.handleData(f.oldPty.pid, Buffer.from('fixture;2;pro'))
      const path = await f.export()
      const bundle = await readBundle(path)
      expect(bundle.version).toBe(3)
      bundle.version = 2
      await writeBundle(path, bundle)
      await expect(f.import(path)).rejects.toThrow('Invalid shell lifecycle handover')
      expect(controllers.adopted).toBe(false)
      bundle.version = 3
      await writeBundle(path, bundle)
      await f.import(path)
      let output = ''
      f.newAccess.sessions.get(f.oldSession.sessionId)!.attachClient({
        onData(data) {
          output += data
        },
        onExit() {}
      })
      f.newPty.handleData(f.newPty.pid, Buffer.from('mpt\x07CARRIED_GAP_VISIBLE'))
      await vi.waitFor(() => expect(output).toBe('CARRIED_GAP_VISIBLE'))
    } finally {
      await f.dispose()
    }
  })

  it('lets the receiver release the validated state lease on physical exit', async () => {
    const f = await fixture()
    try {
      const bundle = await f.export()
      await f.import(bundle)
      detachTerminalHostSessionsForHandover(f.oldAccess)
      expect(existsSync(f.path!)).toBe(true)
      f.oldPty.handleExit(0)
      expect(existsSync(f.path!)).toBe(true)
      const adopted = f.newAccess.sessions.get(f.oldSession.sessionId)!
      f.newPty.handleExit(0)
      await adopted.physicalCompletion
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it('defers an old-owner release until abort even when the session leaves the map', async () => {
    const f = await fixture()
    try {
      await f.export()
      await stateFiles.releaseShellLifecycleStateFile(f.path)
      expect(existsSync(f.path!)).toBe(true)
      f.oldPty.handleExit(0)
      f.oldAccess.sessions.clear()
      await f.abort()
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it('retains the live lease after abort and releases it at later physical exit', async () => {
    const f = await fixture()
    try {
      await f.export()
      await f.abort()
      expect(existsSync(f.path!)).toBe(true)
      f.oldPty.handleExit(0)
      await f.oldSession.physicalCompletion
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it('restores old cleanup ownership when writing the bundle fails', async () => {
    const f = await fixture()
    try {
      const notDirectory = join(f.home, 'not-a-directory')
      await writeFile(notDirectory, 'fixture')
      await expect(
        exportTerminalHostHandover(f.oldAccess, notDirectory, false)
      ).rejects.toMatchObject({
        code: 'ENOTDIR'
      })
      expect(existsSync(f.path!)).toBe(true)
      f.oldPty.handleExit(0)
      await f.oldSession.physicalCompletion
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it('releases a transferred lease when the Rust session was already reaped', async () => {
    const f = await fixture()
    try {
      const bundle = await f.export()
      f.receiver.initialSessions.length = 0
      expect(await f.import(bundle)).toEqual({ importedCount: 0, failedCount: 0 })
      detachTerminalHostSessionsForHandover(f.oldAccess)
      expect(existsSync(dirname(f.path!))).toBe(false)
    } finally {
      await f.dispose()
    }
  })

  it('cleans up a failed adoption even when the exporter retires', async () => {
    const f = await fixture()
    try {
      const bundle = await f.export()
      f.receiver.adoptPty = () => {
        throw new Error('receiver bridge closed')
      }
      expect(await f.import(bundle)).toEqual({ importedCount: 0, failedCount: 1 })
      detachTerminalHostSessionsForHandover(f.oldAccess)
      expect(existsSync(dirname(f.path!))).toBe(false)
    } finally {
      await f.dispose()
    }
  })

  it('keeps the in-flight record tracked when a storage retry races with abort', async () => {
    const f = await fixture()
    const pending = Promise.withResolvers<null>()
    const prepared = { sessions: [f.oldSession] }
    const sessions = f.oldAccess.sessions
    preparedSessions.set(sessions, prepared)
    const record = vi.spyOn(f.oldSession, 'exportHandoverRecord').mockReturnValue(pending.promise)
    try {
      const first = exportPreparedRecord(f.oldAccess, prepared, f.oldSession)
      const retry = exportPreparedRecord(f.oldAccess, prepared, f.oldSession)
      preparedSessions.delete(sessions)
      pending.resolve(null)
      await Promise.all([first, retry])
      expect(record).toHaveBeenCalledTimes(1)
    } finally {
      pending.resolve(null)
      record.mockRestore()
      await f.dispose()
    }
  })

  it('keeps a newer export and its lease when a duplicate abort finishes late', async () => {
    const f = await fixture()
    const reply = Promise.withResolvers<void>()
    try {
      await f.export()
      const first = f.abort()
      f.sender.abortHandover = () => reply.promise
      const late = f.abort()
      await first
      const exportRecord = f.oldSession.exportHandoverRecord
      f.oldSession.exportHandoverRecord = async () => {
        const record = await exportRecord()
        reply.resolve()
        await late
        return record
      }
      const path = await f.export()
      f.oldPty.handleExit(0)
      await f.oldSession.physicalCompletion
      expect(existsSync(f.path!)).toBe(true)
      expect((await readBundle(path)).sessions).toHaveLength(1)
    } finally {
      reply.resolve()
      await f.dispose()
    }
  })

  it('rolls back a lease prepared after disconnect during bundle writing', async () => {
    const f = await fixture()
    try {
      const exportRecord = f.oldSession.exportHandoverRecord
      const started = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      f.oldSession.exportHandoverRecord = async () => {
        started.resolve()
        await resume.promise
        return exportRecord()
      }
      const exporting = exportTerminalHostHandover(f.oldAccess, f.home, false)
      await started.promise
      const aborting = f.abort()
      await new Promise<void>((resolve) => setImmediate(resolve))
      resume.resolve()
      expect(await Promise.all([exporting, aborting])).toEqual([
        { ok: false, reason: 'handover_aborted' },
        true
      ])
      f.oldPty.handleExit(0)
      await f.oldSession.physicalCompletion
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it('does not leak state if the exporter aborts after a failed adoption', async () => {
    const f = await fixture()
    try {
      const bundle = await f.export()
      f.receiver.adoptPty = () => {
        throw new Error('receiver bridge closed')
      }
      expect(await f.import(bundle)).toEqual({ importedCount: 0, failedCount: 1 })
      await f.abort()
      f.oldPty.handleExit(0)
      await f.oldSession.physicalCompletion
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it.each([false, true])(
    'retains cleanup ownership when reaped cleanup closes the bridge (hostLost=%s)',
    async (hostLost) => {
      const f = await fixture()
      const reapedPath = await stateFiles.createShellLifecycleStateFile()
      const prepared = stateFiles.prepareShellLifecycleStateLease(reapedPath)
      const release = stateFiles.releaseShellLifecycleStateFile
      let closed = false
      try {
        if (!prepared) {
          throw new Error('reaped lease fixture unavailable')
        }
        const path = await f.export()
        const bundle = await readBundle(path)
        const reaped = structuredClone(bundle.sessions[0])
        reaped.sessionId = 'already-reaped'
        reaped.rustPty.ptyId = 2
        reaped.shellLifecycle.lease = prepared.receipt
        bundle.sessions.unshift(reaped)
        await writeBundle(path, bundle)
        f.receiver.adoptPty = () => {
          if (closed) {
            throw new Error('receiver bridge closed during cleanup')
          }
          return f.newPty
        }
        f.receiver.resumeStream = async () => {
          if (closed) {
            throw new Error('receiver bridge closed before replay')
          }
        }
        vi.spyOn(stateFiles, 'releaseShellLifecycleStateFile').mockImplementation(
          async (path, unclaimed) => {
            if (path === reapedPath) {
              await Promise.resolve()
              closed = true
              if (hostLost) {
                f.newPty.handleHostLost()
              }
            }
            await release(path, unclaimed)
          }
        )
        expect(await f.import(path)).toEqual({ importedCount: 1, failedCount: 0 })
        detachTerminalHostSessionsForHandover(f.oldAccess)
        expect(existsSync(f.path!)).toBe(true)
        if (hostLost) {
          await expect(readFile(f.path!, 'utf8')).resolves.toBe('')
        } else {
          f.newPty.handleExit(0)
          await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
        }
      } finally {
        vi.restoreAllMocks()
        await prepared?.abort()
        await release(reapedPath)
        await f.dispose()
      }
    }
  )

  it.each(['missing', 'replaced', 'public', 'symlink'])(
    'keeps both terminals and private filtering when one state file is %s',
    async (fault) => {
      const healthy = await createShellLifecycleHandoverFixture(controllers, true, 2)
      const f = await fixture()
      const state = f.path!
      try {
        f.oldAccess.sessions.set(healthy.oldSession.sessionId, healthy.oldSession)
        f.receiver.initialSessions.push(...healthy.receiver.initialSessions)
        f.receiver.adoptPty = ({ ptyId }) => (ptyId === 1 ? f.newPty : healthy.newPty)
        if (fault === 'public') {
          await chmod(state, 0o644)
        } else {
          await rename(state, `${state}.old`)
          if (fault === 'replaced') {
            await writeFile(state, '', { mode: 0o600 })
          }
          if (fault === 'symlink') {
            await symlink(healthy.path!, state)
          }
        }
        const frame = f.frame(1)
        f.oldPty.handleData(f.oldPty.pid, Buffer.from(frame.slice(0, 35)))
        const bundle = await f.export()
        const { sessions } = await readBundle(bundle)
        expect(sessions[0].shellLifecycle).not.toHaveProperty('lease')
        expect(sessions[1].shellLifecycle.lease.path).toBe(healthy.path)
        expect(await f.import(bundle)).toEqual({ importedCount: 2, failedCount: 0 })
        detachTerminalHostSessionsForHandover(f.oldAccess)
        const adopted = f.newAccess.sessions.get(f.oldSession.sessionId)!
        let output = ''
        adopted.attachClient({
          onData(data) {
            output += data
          },
          onExit() {}
        })
        f.newPty.handleData(f.newPty.pid, Buffer.from(`${frame.slice(35)}VISIBLE`))
        await vi.waitFor(() => expect(output).toBe('VISIBLE'))
        expect(await adopted.shellLifecycle.observe('no-children')).toMatchObject({
          phase: 'unknown'
        })
        const other = f.newAccess.sessions.get(healthy.oldSession.sessionId)!
        await writeFile(healthy.path!, `${healthy.binding};1;prompt\n`)
        healthy.newPty.handleData(healthy.newPty.pid, Buffer.from(healthy.frame(1)))
        await vi.waitFor(async () =>
          expect(await other.shellLifecycle.observe('no-children')).toMatchObject({
            phase: 'prompt'
          })
        )
      } finally {
        await f.dispose()
        await healthy.dispose()
        await rm(dirname(state), { recursive: true, force: true })
      }
    }
  )

  it.each(['identity', 'path', 'filter', 'missing after export'])(
    'rejects invalid handover data before controller adoption (%s)',
    async (fault) => {
      const f = await fixture()
      try {
        const bundlePath = await f.export()
        const bundle = await readBundle(bundlePath)
        const lifecycle = bundle.sessions[0].shellLifecycle
        if (fault === 'identity') {
          lifecycle.lease.ino = String(BigInt(lifecycle.lease.ino) + 1n)
        }
        if (fault === 'missing after export') {
          await rm(f.path!)
        }
        if (fault === 'path') {
          lifecycle.lease.path = join(dirname(f.path!), 'unexpected')
          await rename(f.path!, lifecycle.lease.path)
        }
        if (fault === 'filter') {
          lifecycle.filter.sequence = -1
        }
        await writeBundle(bundlePath, bundle)
        await expect(f.import(bundlePath)).rejects.toThrow(
          fault === 'filter' ? 'Invalid shell lifecycle handover' : 'Invalid shell lifecycle lease'
        )
        expect(controllers.adopted).toBe(false)
      } finally {
        await f.dispose()
        await rm(dirname(f.path!), { recursive: true, force: true })
      }
    }
  )

  it.each([1, 2])('imports unbound v%i sessions and preserves output', async (version) => {
    const f = await fixture(false)
    try {
      const bundle = await f.export()
      const legacy = await readBundle(bundle)
      expect(legacy.version).toBe(2)
      if (version === 1) {
        await writeFile(bundle, JSON.stringify({ ...legacy, version: 1 }))
      }
      expect(await f.import(bundle)).toEqual({ importedCount: 1, failedCount: 0 })
      let output = ''
      f.newAccess.sessions.get(f.oldSession.sessionId)!.attachClient({
        onData(data) {
          output += data
        },
        onExit() {}
      })
      f.newPty.handleData(f.newPty.pid, Buffer.from('LEGACY_VISIBLE'))
      await vi.waitFor(() => expect(output).toContain('LEGACY_VISIBLE'))
    } finally {
      await f.dispose()
    }
  })
})
