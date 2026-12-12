import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { captureRexRetirement } from './rex-retirement-evidence'
import type * as ProcessRowModule from '../../provider-process/provider-process-row-read'
import type * as DescendantModule from '../../pty/process-retirement/pty-descendant-termination'
import { readPosixProcessRow } from '../../provider-process/provider-process-row-read'
import { readProcessTableBeforeDeadline } from '../../pty/process-retirement/pty-descendant-termination'
import { RexProcessInspector } from './rex-process-inspection'
import { RexControl } from './rex-control'
import { RexSessionStore } from './rex-session-store'
import { RexPtyProvider } from './rex-pty-provider'
import { matchesRexRootIdentity } from './rex-root-identity'
import { observePtyForeground } from '../../pty/process-retirement/pty-master-foreground-observation'
import { inspectRexRecord } from './rex-inspect-record'
import type { RexSessionRecord } from './rex-session-record'

vi.mock('../../provider-process/provider-process-row-read', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessRowModule>()),
  readPosixProcessRow: vi.fn()
}))
vi.mock('../../pty/process-retirement/pty-descendant-termination', async (importOriginal) => ({
  ...(await importOriginal<typeof DescendantModule>()),
  readProcessTableBeforeDeadline: vi.fn()
}))
vi.mock('./rex-root-identity', () => ({ matchesRexRootIdentity: vi.fn() }))
vi.mock('../../pty/process-retirement/pty-master-foreground-observation', () => ({
  observePtyForeground: vi.fn()
}))
vi.mock('./rex-inspect-record', () => ({ inspectRexRecord: vi.fn() }))

function record(): RexSessionRecord {
  return {
    version: 1,
    backend: 'rex-local',
    id: `rex-${randomUUID()}`,
    incarnationId: randomUUID(),
    sessionId: `session:${randomUUID()}`,
    blockId: `block:${randomUUID()}`,
    rootPid: 123,
    rootIdentity: { startedAt: 'clock-tick:10', resolution: 'clock-tick' },
    cwd: '/tmp',
    server: { host_id: 'test', instance_id: 'test' }
  }
}
describe('Rex evidence boundary regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetAllMocks()
    vi.useRealTimers()
  })
  it('does not capture an unrelated reused root PID as retirement evidence', async () => {
    const r = record()
    vi.mocked(readPosixProcessRow)
      .mockResolvedValueOnce({
        pid: r.rootPid,
        ppid: 1,
        pgid: 123,
        startedAt: 'clock-tick:10',
        startResolution: 'clock-tick'
      })
      .mockResolvedValueOnce({
        pid: r.rootPid,
        ppid: 1,
        pgid: 123,
        startedAt: 'clock-tick:20',
        startResolution: 'clock-tick'
      })
    vi.mocked(readProcessTableBeforeDeadline).mockResolvedValue({
      rows: [{ pid: 123, ppid: 1, pgid: 123, startedAt: 'Fri Nov 27 09:00:00 2026' }],
      capturedAtMs: Date.now()
    })
    expect(await captureRexRetirement(r, Date.now() + 5000, true)).toEqual([])
    expect(readPosixProcessRow).toHaveBeenCalledTimes(2)
  })
  it('does not return foreground evidence aged out by the final journal check', async () => {
    vi.useFakeTimers()
    const r = record()
    const store = new RexSessionStore('/unused/store')
    vi.spyOn(store, 'read').mockResolvedValue(r)
    const check = vi
      .spyOn(store.retirements, 'assertAvailable')
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 5001)
      })
    vi.mocked(matchesRexRootIdentity).mockResolvedValue(true)
    vi.mocked(observePtyForeground).mockResolvedValue({
      verdict: 'observed',
      processName: 'bash',
      foregroundKind: 'shell',
      source: 'posix-process-table'
    })
    const connection = {
      call: vi.fn(async (method: string) =>
        method === 'server.status'
          ? r.server
          : { child: { pid: r.rootPid }, foreground: { pid: r.rootPid } }
      ),
      close: vi.fn()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the inspection fixture supplies only the call and close methods used by the inspector.
    vi.spyOn(RexControl, 'connect').mockResolvedValue(connection as unknown as RexControl)
    const result = await new RexProcessInspector('/unused/socket', store).inspect(r.id, {
      foregroundOnly: true
    })
    expect(check).toHaveBeenCalledTimes(2)
    expect(result.childProcessEvidence).toBe('unverifiable')
    expect(result.foregroundObservation).toBeUndefined()
    expect(connection.close).toHaveBeenCalledOnce()
  })
  it.each(['removed', 'replaced'] as const)(
    'does not return a record %s during inventory inspection',
    async (mode) => {
      const r = record()
      const store = new RexSessionStore('/unused/store')
      vi.spyOn(store, 'recoverFresh').mockResolvedValue(false)
      vi.spyOn(store.retirements, 'read').mockResolvedValue(null)
      vi.spyOn(store, 'list')
        .mockResolvedValueOnce([r])
        .mockResolvedValueOnce(mode === 'removed' ? [] : [{ ...r, incarnationId: randomUUID() }])
      vi.mocked(inspectRexRecord).mockResolvedValue({
        id: r.id,
        incarnationId: r.incarnationId,
        rootProcessId: r.rootPid,
        cwd: r.cwd,
        title: 'Rex'
      })
      const connection = { close: vi.fn() }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inspection is mocked at its read-only boundary; the remaining inventory operation only closes this fixture.
      vi.spyOn(RexControl, 'connect').mockResolvedValue(connection as unknown as RexControl)
      const provider = new RexPtyProvider('/unused/socket', store, async () => {
        throw new Error('unexpected decode')
      })
      const result = provider.listProcesses({ ptyIds: [r.id] })
      await (mode === 'removed'
        ? expect(result).resolves.toEqual([])
        : expect(result).rejects.toThrow('identity changed'))
      expect(inspectRexRecord).toHaveBeenCalledOnce()
      expect(connection.close).toHaveBeenCalledOnce()
    }
  )
})
