import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkPluginPanels } from './plugin-panel-check'
import { findPluginTestFiles, PLUGIN_TEST_FILE, runPluginTests } from './plugin-test-runner'

const REPO_PLUGINS = resolve(__dirname, '../../../../plugins')
// Plugins that live in the repository (plugins/*/src/*.test.tsx) run through `topo plugin test`.
const TESTED_REPO_PLUGINS = existsSync(REPO_PLUGINS)
  ? readdirSync(REPO_PLUGINS).filter((name) => {
      const src = join(REPO_PLUGINS, name, 'src')
      return existsSync(src) && readdirSync(src).some((file) => PLUGIN_TEST_FILE.test(file))
    })
  : []

describe('the repository plugins', () => {
  // Why one test with a for loop rather than it.each: a vitest suite with no cases at all (no
  // plugins/ checked into this fork) errors as empty, and skipIf avoids the lint ban on if
  // statements in tests while still registering a real (if skipped) test either way.
  it.skipIf(TESTED_REPO_PLUGINS.length === 0)(
    'each repository plugin passes its own tests and renders without problems',
    async () => {
      for (const plugin of TESTED_REPO_PLUGINS) {
        const dir = join(REPO_PLUGINS, plugin)
        const files = await findPluginTestFiles(dir)
        expect(await runPluginTests({ dir, files, quietStdout: true })).toMatchObject({
          runner: 'node',
          code: 0
        })
        const checks = await checkPluginPanels(dir)
        expect(checks.map(({ issues }) => issues)).toEqual(checks.map(() => []))
      }
    },
    // Each plugin starts its own Node process and transpiles the plugin.
    120_000 * Math.max(TESTED_REPO_PLUGINS.length, 1)
  )
})
