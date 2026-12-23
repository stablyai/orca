import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { pluginTestingFiles } from './plugin-test-runner'

// The launcher sets this before the CLI loads; the CLI consumes it at load.
const appRoot = vi.hoisted(() => {
  const root = '/Applications/Orca.app/Contents/Resources/app.asar.unpacked'
  process.env.ORCA_CLI_APP_ROOT = root
  return root
})

vi.mock('../../../shared/runtime/bun-compiled-executable', () => ({
  isBunCompiledExecutable: () => true
}))

// #70680: a compiled runtime's __dirname names the CI checkout, not the installed app.
it('loads the testing files from the app the launcher names in a compiled runtime', () => {
  expect(pluginTestingFiles().register).toBe(
    join(appRoot, 'resources', 'plugins', 'declarative', 'orca-test-register.mjs')
  )
  expect(process.env.ORCA_CLI_APP_ROOT).toBeUndefined()
})
