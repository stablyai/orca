// Direct-ingestion tests bypass the PTY spawn that normally loads the emulator.
import { beforeAll, expect } from 'vitest'
import { loadHeadlessEmulator } from '../../../../src/main/daemon/emulation/headless-emulator-loader'

beforeAll(async () => {
  const path = expect.getState().testPath?.replaceAll('\\', '/')
  if (path?.includes('/src/main/') && !path.endsWith('/headless-emulator-loader.test.ts')) {
    await loadHeadlessEmulator()
  }
})
