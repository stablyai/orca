import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getRuntimeRestartMarkerPath } from '../../../../shared/remote-runtime/bootstrap/runtime-restart-marker'
import { writeRuntimeRestartMarker } from './runtime-restart-marker-file'

it('withdraws only the restart marker that this attempt published', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-restart-'))
  try {
    const marker = getRuntimeRestartMarkerPath(dir)
    const withdraw = await writeRuntimeRestartMarker(dir, 'relaunch')
    const update = writeRuntimeRestartMarker(dir, 'update')
    await withdraw?.()
    const clearUpdate = await update
    expect(JSON.parse(await readFile(marker, 'utf8')).reason).toBe('update')
    await clearUpdate?.()
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
