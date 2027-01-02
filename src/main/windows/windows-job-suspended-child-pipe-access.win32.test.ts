import { randomUUID } from 'node:crypto'
import { getDaclAces } from '@orca/windows-security'
import { expect, it } from 'vitest'
import { windowsJobObjectApi } from './windows-job-object'

const LOCAL_SYSTEM = 'S-1-5-18'
const ADMINISTRATORS = 'S-1-5-32-544'
const OWNER_RIGHTS = 'S-1-3-4'
const FILE_ALL_ACCESS = 0x1f01ff

it
  .runIf(process.platform === 'win32')
  .each(['spawnSuspendedInJob', 'spawnSuspendedWithJobList'] as const)(
  '%s keeps other local accounts off the child’s stdio pipes',
  (launcher) => {
    const api = windowsJobObjectApi()
    const spawn = api?.[launcher]
    if (!api || !spawn) {
      throw new Error(`The windows-process-tree addon does not export ${launcher}`)
    }
    const job = api.createKillOnCloseJob()
    const prefix = `\\\\.\\pipe\\orca-agent-test-${randomUUID()}`
    let pendingStart: unknown = null
    try {
      // Never resumed: canceling or closing the job ends the start/child.
      const result =
        launcher === 'spawnSuspendedInJob'
          ? api.spawnSuspendedInJob!(
              job,
              process.execPath,
              'node',
              '',
              '',
              '',
              prefix,
              () => {},
              () => {}
            )
          : api.spawnSuspendedWithJobList!(
              job,
              process.execPath,
              'node',
              '',
              '',
              '',
              prefix,
              () => {}
            )
      if (launcher === 'spawnSuspendedInJob' && result.ok && 'start' in result) {
        pendingStart = result.start
        expect(result).toMatchObject({ ok: true, start: expect.anything() })
      } else {
        expect(result).toMatchObject({ ok: true })
      }
      // Windows' default pipe DACL fails this read with error 87 instead of returning its entries.
      for (const pipe of ['-0', '-1', '-2']) {
        expect(getDaclAces(`${prefix}${pipe}`)).toEqual({
          protected: true,
          aces: [LOCAL_SYSTEM, ADMINISTRATORS, OWNER_RIGHTS].map((sid) => ({
            type: 0,
            flags: 0,
            mask: FILE_ALL_ACCESS,
            sid
          }))
        })
      }
      if (pendingStart !== null) {
        const start = pendingStart
        pendingStart = null
        api.cancelSpawn?.(start)
      }
    } finally {
      if (pendingStart !== null) {
        api.cancelSpawn?.(pendingStart)
      }
      api.terminateJob(job)
    }
  }
)
