import { defineConfig } from 'vitest/config'
import { vitestBaseConfig } from './vitest.config.ts'
import { nodeRuntimePool } from './scripts/test-runtime/node-worker/vitest-node-runtime-pool.ts'

// Perf contracts: the only tests allowed to count work (docs/agents-md-refs/test-antipatterns.md#perf-contracts).
const contractGlobs = [
  'src/**/*.performance.test.{ts,tsx,mjs}',
  'config/scripts/**/*.performance.test.{ts,tsx,mjs}',
  'tests/tools/**/*.performance.test.{ts,tsx,mjs}'
]

export default defineConfig({
  ...vitestBaseConfig,
  test: {
    ...vitestBaseConfig.test,
    ...(process.versions.bun ? { pool: 'node-runtime', poolRunner: nodeRuntimePool } : {}),
    include: contractGlobs,
    benchmark: { include: [] },
    retry: 0
  }
})
