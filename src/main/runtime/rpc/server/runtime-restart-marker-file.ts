import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import {
  getRuntimeRestartMarkerPath,
  type RuntimeRestartMarker,
  type RuntimeRestartReason
} from '../../../../shared/remote-runtime/bootstrap/runtime-restart-marker'

const operations = new Map<string, Promise<void>>()

/** Tells CLI callers in surviving terminals that the app is coming back, not gone. */
export function writeRuntimeRestartMarker(
  userDataPath: string,
  reason: RuntimeRestartReason
): Promise<(() => Promise<void>) | undefined> {
  const marker: RuntimeRestartMarker = { reason, writtenAt: Date.now(), pid: process.pid }
  const markerPath = getRuntimeRestartMarkerPath(userDataPath)
  const contents = JSON.stringify({ ...marker, attemptId: randomUUID() })
  return runKeyedSerializedOperation(operations, markerPath, async () => {
    const tempPath = `${markerPath}.${process.pid}.tmp`
    try {
      // Rename so a CLI reading mid-write never sees a torn marker and skips the wait.
      await writeFile(tempPath, contents, { mode: 0o600 })
      await rename(tempPath, markerPath)
      return () => clearRuntimeRestartMarker(userDataPath, contents)
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {})
      console.warn('[runtime] Could not write the restart marker:', error)
      return undefined
    }
  })
}

export function clearRuntimeRestartMarker(userDataPath: string, expected?: string): Promise<void> {
  const path = getRuntimeRestartMarkerPath(userDataPath)
  return runKeyedSerializedOperation(operations, path, async () => {
    try {
      // An update or another relaunch may have replaced a withdrawn attempt's marker.
      if (expected !== undefined && (await readFile(path, 'utf8')) !== expected) {
        return
      }
      await rm(path, { force: true })
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.warn('[runtime] Could not clear the restart marker:', error)
      }
    }
  })
}
