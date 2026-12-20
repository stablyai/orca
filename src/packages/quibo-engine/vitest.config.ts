import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { conditions: ['orca-source'] },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    passWithNoTests: true,
    globalSetup: ['src/db/__fixtures__/temporary-database-sweep.ts'],
    pool: 'forks',
    maxWorkers: 2,
    testTimeout: 30_000
  }
})
