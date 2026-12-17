// Existing direct-ingestion tests assume a warm PTY mirror. The gate suite exercises first use.
import { beforeAll, expect } from 'vitest'
import { loadHeadlessEmulator } from '../../../../src/main/daemon/emulation/headless-emulator-loader'

beforeAll(async () => {
  const path = expect.getState().testPath?.replaceAll('\\', '/')
  if (path?.includes('/src/main/') && !path.endsWith('/headless-emulator-gate.test.ts')) {
    await loadHeadlessEmulator()
  }
})
