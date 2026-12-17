import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { describeProcessFailure } from '../../tool-invocation/process-failure-message.mjs'

const ENTRY = 'claude-external-policy-worker-entry.js'
const PROBE = `
const { Worker } = require('node:worker_threads')
const { join } = require('node:path')
const root = process.argv[2]
const worker = new Worker(join(root, '${ENTRY}'), {
  execArgv: [],
  env: { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: join(root, 'config') },
  workerData: { cwd: root }
})
const timer = setTimeout(() => process.exit(3), 20000)
worker.once('error', (error) => { console.error(error); process.exit(4) })
worker.once('exit', () => process.exit(5))
worker.once('message', async ({ settings }) => {
  if (!Array.isArray(settings?.sources) || typeof settings.machinePolicy?.didNotLoad !== 'boolean') {
    process.exit(6)
  }
  worker.removeAllListeners('exit')
  await worker.terminate()
  clearTimeout(timer)
})
`

// Copy only the shipped entry so repository dependencies cannot satisfy missing artifact imports.
export function smokeClaudeExternalPolicyWorker(outDir, { runtimePath } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-claude-policy-artifact-'))
  try {
    copyFileSync(resolve(outDir, ENTRY), join(directory, ENTRY))
    mkdirSync(join(directory, 'config'))
    const probe = join(directory, 'probe.cjs')
    writeFileSync(probe, PROBE)
    const result = runProcessSync({
      program: runtimePath ?? process.execPath,
      args: [probe, directory],
      env: { PATH: process.env.PATH, ORCA_BACKGROUND_LAUNCH: '1' },
      timeoutMs: 30_000,
      maxOutputBytes: 64 * 1024
    })
    if (result.code !== 0 || result.timedOut) {
      throw new Error(`Claude policy worker smoke failed: ${describeProcessFailure(result)}`)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
