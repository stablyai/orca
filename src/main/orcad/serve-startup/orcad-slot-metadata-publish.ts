// Publish canonical slot markers only after instance-lock acquisition and readiness so duplicate launches never clobber a live server.
import { chmodSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ORCAD_MANAGED_SLOT_DIR_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import {
  ORCAD_PID_FILENAME,
  ORCAD_READINESS_FILENAME
} from '../../managed-server/install/orcad-remote-host-support'
import type { ServeReadinessOutput } from '../../server/serve-readiness'

function writePrivateAtomicFile(path: string, contents: string): void {
  const staged = `${path}.publish-${process.pid}`
  try {
    writeFileSync(staged, contents, { mode: 0o600 })
    if (process.platform !== 'win32') {
      chmodSync(staged, 0o600)
    }
    renameSync(staged, path)
  } catch (error) {
    try {
      unlinkSync(staged)
    } catch {
      // Best-effort cleanup of the staged file.
    }
    throw error
  }
}

/** Atomically publish `.orcad-readiness` and `.orcad-pid` once this process owns `orcad.lock` and is serving. */
export function publishManagedOrcadSlotMetadata(
  renderedLine: string,
  output: ServeReadinessOutput,
  env: NodeJS.ProcessEnv = process.env
): void {
  if (output.mode !== 'json') {
    return
  }
  const slotDir = env[ORCAD_MANAGED_SLOT_DIR_ENV]?.trim()
  if (!slotDir) {
    return
  }
  try {
    writePrivateAtomicFile(join(slotDir, ORCAD_READINESS_FILENAME), renderedLine)
    if (process.platform !== 'win32') {
      writePrivateAtomicFile(join(slotDir, ORCAD_PID_FILENAME), `${process.pid}\n`)
    }
  } catch (error) {
    console.error('[orcad] failed to publish managed slot metadata:', error)
  }
}
