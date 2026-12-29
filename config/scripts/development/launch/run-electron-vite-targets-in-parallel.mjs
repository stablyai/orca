import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const buildScript = fileURLToPath(
  new URL('../../desktop-build/execution/run-electron-vite-build.mjs', import.meta.url)
)
// Use CommonJS .cts wrapper so concurrent electron-vite targets do not share timestamped ESM temp file.
const targetConfig = fileURLToPath(
  new URL('../../../electron-vite-target.config.cts', import.meta.url)
)
const args = process.argv.slice(2)
const targetsArg = args.find((arg) => arg.startsWith('--targets='))
const targets = targetsArg?.split('=')[1].split(',') ?? ['main', 'preload', 'renderer']
const serial = args.includes('--serial')
const buildArgs = args.filter((arg) => arg !== targetsArg && arg !== '--serial')

function buildTarget(target) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [buildScript, '--config', targetConfig, '--ignoreConfigWarning', ...buildArgs],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          ORCA_ELECTRON_VITE_TARGET: target
        }
      }
    )

    child.on('error', reject)
    child.on('exit', (code, signal) => {
      if (signal) {
        reject(new Error(`Electron Vite ${target} build exited with signal ${signal}`))
      } else if (code !== 0) {
        reject(new Error(`Electron Vite ${target} build exited with code ${code}`))
      } else {
        resolve()
      }
    })
  })
}

const results = []
if (serial) {
  for (const target of targets) {
    results.push(...(await Promise.allSettled([buildTarget(target)])))
  }
} else {
  results.push(...(await Promise.allSettled(targets.map(buildTarget))))
}
const failures = results.filter((result) => result.status === 'rejected')

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(failure.reason)
  }
  process.exit(1)
}
