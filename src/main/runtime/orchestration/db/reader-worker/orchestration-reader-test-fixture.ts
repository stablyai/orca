// Tests: answer orchestration reads with the reader thread's own handler and read-only connection,
// without the thread, so reads that never run in place can still be exercised on a database file.
import { vi } from 'vitest'
import { orchestrationDbFile, orchestrationReader } from './orchestration-reader-client'
import { closeOrchestrationReader, handleOrchestrationRead } from './orchestration-reader-entry'
import type { OrchestrationReaderRequest } from './orchestration-reader-protocol'

export function readThroughReaderEntry(): () => void {
  const spy = vi
    .spyOn(orchestrationReader(), 'read')
    .mockImplementation(async (connection, read, args) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` arrive as one correlated pair.
      const request = {
        id: 1,
        path: orchestrationDbFile(connection),
        read,
        args
      } as OrchestrationReaderRequest
      const response = structuredClone(handleOrchestrationRead(request))
      if (!response.ok) {
        throw new Error(response.error)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader answers `read` with its own value type.
      return response.value as never
    })
  return () => {
    spy.mockRestore()
    closeOrchestrationReader()
  }
}
