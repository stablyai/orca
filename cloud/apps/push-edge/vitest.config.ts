import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // A string tsconfig skips the lookup, which otherwise climbs to the desktop app's tsconfig.
  oxc: { tsconfig: false },
  resolve: {
    // Sources imported from sibling packages resolve `zod` to this package's copy.
    dedupe: ['zod'],
    alias: {
      '@orca-cloud/push-contract': fileURLToPath(
        new URL('../../packages/push-contract/src', import.meta.url)
      )
    }
  },
  test: { include: ['test/**/*.test.ts'] }
})
