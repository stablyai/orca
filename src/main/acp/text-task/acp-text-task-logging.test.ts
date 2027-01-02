import type * as fsPromises from 'node:fs/promises'
import { rm } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import {
  captureProductionLogs,
  expectWrite
} from '../../native-chat/agent-session-wire/host/structured-agent-session-log-capture.test-support'
import {
  expectNoMarkers,
  MARKERS
} from '../../text-generation/failures/failure-log-containment.test-support'
import { AcpAgentExitedError } from '../transport/acp-errors'
import { cleanupAcpTextTaskProtocol, removeAcpTextTaskDir } from './acp-text-task-policy'

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof fsPromises>()),
  rm: vi.fn()
}))

it('logs both naming helper cleanup failures as fixed records', async () => {
  const path = `/tmp/${MARKERS.path}`
  const stderr = `agent stderr ${MARKERS.stderr}`
  vi.mocked(rm).mockRejectedValue(
    Object.assign(new Error(`EACCES: permission denied, rmdir '${path}'`), { code: 'EACCES', path })
  )
  const capture = captureProductionLogs()
  try {
    await removeAcpTextTaskDir(path, capture.logger)
    await cleanupAcpTextTaskProtocol(
      () => Promise.reject(new AcpAgentExitedError(stderr, stderr)),
      capture.logger
    )

    expect(capture.records).toHaveLength(2)
    expect(capture.calls).toHaveLength(2)
    expectWrite(capture, 0, 'acp-text-task', 'Naming helper files could not be removed')
    expectWrite(capture, 1, 'acp-text-task', 'Naming helper protocol cleanup failed')
    expectNoMarkers([...capture.records, ...capture.calls])
  } finally {
    capture.restore()
  }
})
