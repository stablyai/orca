import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EmulatorError } from './emulator-errors'

/** Bytes of a capture a device tool can only write to a file. */
export async function withEmulatorCaptureFile(
  extension: string,
  write: (path: string) => Promise<void>
): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-emulator-capture-'))
  try {
    const path = join(dir, `capture.${extension}`)
    await write(path)
    const bytes = await readFile(path)
    if (bytes.length === 0) {
      throw new EmulatorError('emulator_error', 'The emulator returned an empty capture.')
    }
    return bytes
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
