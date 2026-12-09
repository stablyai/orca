import { pathToFileURL } from 'node:url'
import type { ResolvedSettings } from '@anthropic-ai/claude-agent-sdk'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'

// A fresh isolate reads this account's policy without SDK caches or mutating the app environment.
const source = `
const { parentPort, workerData } = require('node:worker_threads');
import(workerData.sdk).then(async ({ resolveSettings }) => {
  parentPort.postMessage(await resolveSettings({ cwd: workerData.cwd, settingSources: [] }));
}).catch(() => { throw new Error('Claude managed policy could not be verified'); });
`

export async function readExternalClaudePolicy(
  cwd: string,
  configDir: string,
  env: Record<string, string>
): Promise<ResolvedSettings> {
  const worker = spawnWorkerThread(source, {
    name: 'orca-claude-external-policy',
    eval: true,
    env: { ...env, CLAUDE_CONFIG_DIR: configDir },
    workerData: {
      cwd,
      sdk: pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href
    }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<ResolvedSettings>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('Claude managed policy verification timed out')),
        15_000
      )
      worker.once('message', (settings: ResolvedSettings) => resolve(settings))
      worker.once('error', () => reject(new Error('Claude managed policy could not be verified')))
      worker.once('exit', () => reject(new Error('Claude managed policy reader exited')))
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}
