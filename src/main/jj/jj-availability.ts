import { access } from 'node:fs/promises'
import { isMissingCommandBinaryError } from '../git/command-runner/process-capture/exec-error'
import { isSupportedJjVersion, parseJjVersion, type JjVersion } from '../../shared/jj/jj-version'
import type { JjExecFile, JjExecOptions } from './jj-exec-file'

export type JjAvailability =
  | { status: 'available'; version: JjVersion }
  | { status: 'unsupported-version'; version: JjVersion }
  | { status: 'missing' }

/**
 * Resolves `missing` only when the spawn proved jj absent. Every other failure, including version
 * output it cannot read, rejects so callers keep an unknown answer instead of a wrong one.
 */
export async function probeJjAvailability(
  exec: JjExecFile,
  options: JjExecOptions
): Promise<JjAvailability> {
  let stdout: string
  try {
    ;({ stdout } = await exec(['--version'], options))
  } catch (err) {
    if (isMissingCommandBinaryError(err)) {
      try {
        await access(options.cwd)
        return { status: 'missing' }
      } catch {
        // Node reports the same spawn ENOENT for a missing binary and a missing cwd.
      }
    }
    throw err
  }
  const version = parseJjVersion(stdout)
  if (!version) {
    throw new Error('unrecognized `jj --version` output')
  }
  return { status: isSupportedJjVersion(version) ? 'available' : 'unsupported-version', version }
}
