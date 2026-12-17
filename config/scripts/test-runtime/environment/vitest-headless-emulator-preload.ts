// Spawn and attach load the PTY mirror's emulator before a byte arrives; main tests that feed bytes directly start there too.
import { beforeAll, expect } from 'vitest'
import { loadHeadlessEmulator } from '../../../../src/main/daemon/emulation/headless-emulator-loader'

beforeAll(async () => {
  if (expect.getState().testPath?.replaceAll('\\', '/').includes('/src/main/')) {
    await loadHeadlessEmulator()
  }
})
