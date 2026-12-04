import { verifyPreloadOutput } from '../output-contracts/preload-output-contract.mjs'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { appendBuildOldSpaceOption } from '../../tool-invocation/node-old-space-limit.mjs'
import { ensureUnpackagedProviderExec } from '../../native-build/posix/unpackaged-provider-exec.mjs'
import { withRolldownThreadLimit } from '../../tool-invocation/rolldown-thread-limit.mjs'
import {
  RENDERER_BUILD_DIR,
  verifyRendererBootGraph
} from '../output-contracts/renderer-boot-graph.mjs'
import { stageBundledTypeScriptPlugin } from '../../plugin-build/packaging/stage-bundled-language-plugins.mjs'
import {
  isProductionElectronViteBuild,
  verifyProductionTestSeamsInTarget
} from '../output-contracts/verify-production-test-seams.mjs'

const require = createRequire(import.meta.url)
const electronVitePackageJson = require.resolve('electron-vite/package.json')
const electronViteCli = path.join(path.dirname(electronVitePackageJson), 'bin', 'electron-vite.js')

// Reserve OS memory on smaller hosts; release renderer builds have OOMed GitHub macOS runners.
const nodeOptions = appendBuildOldSpaceOption(process.env.NODE_OPTIONS)
const target = process.env.ORCA_ELECTRON_VITE_TARGET
if (!target || target === 'main') {
  await stageBundledTypeScriptPlugin(
    path.resolve(import.meta.dirname, '../../../../out/plugins/launch'),
    {
      includeThemes: true
    }
  )
}

const child = spawn(process.execPath, [electronViteCli, 'build', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: {
    ...withRolldownThreadLimit(process.env),
    NODE_OPTIONS: nodeOptions
  }
})

child.on('exit', async (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }

  if (code !== 0) {
    process.exit(code ?? 1)
  }

  // Check boot graph only after renderer target completes; parallel main/preload targets must not read half-written renderer output.
  const builtRenderer =
    (!target || target === 'renderer') && fs.existsSync(path.join(RENDERER_BUILD_DIR, 'index.html'))
  if (!target || target === 'preload') {
    try {
      await verifyPreloadOutput()
    } catch (error) {
      console.error(error)
      process.exit(1)
    }
  }
  // Packaging rebuilds its own target with the release toolchain.
  if ((!target || target === 'main') && process.platform !== 'win32') {
    try {
      ensureUnpackagedProviderExec()
    } catch (error) {
      console.error(error)
      process.exit(1)
    }
  }
  if (isProductionElectronViteBuild(process.argv.slice(2))) {
    try {
      if (!target || target === 'main') {
        verifyProductionTestSeamsInTarget(path.join(process.cwd(), 'out', 'main'), 'out/main')
      }
      if (!target || target === 'preload') {
        verifyProductionTestSeamsInTarget(
          path.join(process.cwd(), 'out', 'preload'),
          'out/preload',
          { checkPreloadFold: true }
        )
      }
      if (builtRenderer) {
        verifyProductionTestSeamsInTarget(
          path.join(process.cwd(), RENDERER_BUILD_DIR),
          'out/renderer'
        )
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      process.exit(1)
    }
  }
  process.exit(builtRenderer ? verifyRendererBootGraph() : 0)
})
