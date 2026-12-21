import { defineConfig } from 'vitest/config'
import mobileVitestConfig from '../mobile/vitest.config.ts'
import { vitestBaseConfig } from './vitest.config.ts'
import { nodeRuntimePool } from './scripts/test-runtime/node-worker/vitest-node-runtime-pool.ts'

// Perf contracts: the only tests allowed to count work (docs/agents-md-refs/test-antipatterns.md#perf-contracts).
const contractGlobs = [
  'src/**/*.performance.test.{ts,tsx,mjs}',
  'config/scripts/**/*.performance.test.{ts,tsx,mjs}',
  'tests/tools/**/*.performance.test.{ts,tsx,mjs}'
]

const mobileContractGlobs = [
  'src/**/*.performance.test.{ts,tsx,mjs}',
  'scripts/**/*.performance.test.{ts,tsx,mjs}'
]

const desktopProject = {
  extends: false,
  ...vitestBaseConfig,
  test: {
    ...vitestBaseConfig.test,
    name: 'desktop',
    ...(process.versions.bun ? { pool: 'node-runtime', poolRunner: nodeRuntimePool } : {}),
    include: contractGlobs,
    benchmark: { include: [] },
    retry: 0
  }
}

const mobileProject = {
  extends: false,
  ...mobileVitestConfig,
  test: {
    ...mobileVitestConfig.test,
    name: 'mobile',
    env: {
      ...mobileVitestConfig.test?.env,
      ORCA_BACKGROUND_LAUNCH: '1'
    },
    ...(vitestBaseConfig.test?.maxWorkers ? { maxWorkers: vitestBaseConfig.test.maxWorkers } : {}),
    include: mobileContractGlobs,
    benchmark: { include: [] },
    retry: 0
  }
}

export default defineConfig({
  ...vitestBaseConfig,
  test: {
    ...vitestBaseConfig.test,
    onConsoleLog: (log, type, entity) =>
      entity?.project.name === 'mobile'
        ? mobileVitestConfig.test?.onConsoleLog?.(log, type, entity)
        : vitestBaseConfig.test?.onConsoleLog?.(log, type, entity),
    benchmark: { include: [] },
    retry: 0,
    projects: [desktopProject, mobileProject]
  }
})
