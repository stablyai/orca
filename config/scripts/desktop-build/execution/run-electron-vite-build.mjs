import '../../test-runtime/environment/remove-live-orca-env.mjs'
import { canReuseBuildOutput, openBuildOutput } from './build-output-cache.mjs'
import { verifyPreloadOutput } from '../output-contracts/preload-output-contract.mjs'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { appendBuildOldSpaceOption } from '../../tool-invocation/node-old-space-limit.mjs'
import { ensureUnpackagedProviderExec } from '../../native-build/posix/unpackaged-provider-exec.mjs'
import { buildHostProcessQueryMacos } from '../../native-build/macos/build-process-query-macos.mjs'
import { withRolldownThreadLimit } from '../../tool-invocation/rolldown-thread-limit.mjs'
import {
  RENDERER_BUILD_DIR,
  verifyRendererBootGraph
} from '../output-contracts/renderer-boot-graph.mjs'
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
const args = process.argv.slice(2)
const buildOutput = openBuildOutput(process.cwd(), target, args)

if (!target && canReuseBuildOutput(args)) {
  // Built one by one, each target is reused on its own at no more memory than one combined build.
  const runTargets = path.join(
    import.meta.dirname,
    '../../development/launch/run-electron-vite-targets-in-parallel.mjs'
  )
  const child = spawn(process.execPath, [runTargets, '--serial', ...args], { stdio: 'inherit' })
  exitWith(child, (code) => process.exit(code))
} else if (buildOutput?.restore()) {
  console.log(
    `[build-cache] out/${target}: inputs unchanged, reused an earlier build (ORCA_BUILD_OUTPUT_CACHE=0 rebuilds)`
  )
  await finishBuild()
} else {
  const child = spawn(process.execPath, [electronViteCli, 'build', ...args], {
    stdio: 'inherit',
    env: {
      ...withRolldownThreadLimit(process.env),
      NODE_OPTIONS: nodeOptions,
      ...(buildOutput && { ORCA_BUILD_MODULES_FILE: buildOutput.modulesFile })
    }
  })
  exitWith(child, async (code) => {
    if (code !== 0) {
      process.exit(code)
    }
    buildOutput?.store()
    await finishBuild()
  })
}

function exitWith(child, onExit) {
  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal)
      return
    }
    return onExit(code ?? 1)
  })
}

async function finishBuild() {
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
      buildHostProcessQueryMacos()
    } catch (error) {
      console.error(error)
      process.exit(1)
    }
  }
  if (isProductionElectronViteBuild(args)) {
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
}
