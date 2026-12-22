import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ModelManager } from './model-manager'

it('releases the downloading state when the model cache stops being a directory', async () => {
  // A non-ASCII Windows temp path would redirect the cache into ProgramData.
  const root = mkdtempSync('orca-speech-')
  const cache = join(root, 'models')
  const modelId = 'parakeet-tdt-0.6b-v3-int8'
  try {
    const manager = new ModelManager(cache, () => {
      throw new Error('Unexpected network request')
    })
    rmSync(cache, { recursive: true })
    writeFileSync(cache, 'unavailable')

    await expect(manager.downloadModel(modelId)).rejects.toMatchObject({ code: expect.any(String) })
    expect((await manager.getModelState(modelId)).status).toBe('not-downloaded')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
