import type { ResolvedSettings } from '@anthropic-ai/claude-agent-sdk'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'

import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'

export type ClaudePolicyWorkerResult = { settings: ResolvedSettings } | { error: string }

export async function readExternalClaudePolicy(
  cwd: string,
  configDir: string,
  env: Record<string, string>
): Promise<ResolvedSettings> {
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'claude-external-policy-worker-entry.js'
  )
  const worker = spawnWorkerThread(entry, {
    name: 'orca-claude-external-policy',
    env: { ...env, CLAUDE_CONFIG_DIR: configDir },
    workerData: { cwd }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<ResolvedSettings>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('Claude managed policy verification timed out')),
        15_000
      )
      worker.once('message', (result: ClaudePolicyWorkerResult) => {
        if ('error' in result) {
          reject(new Error(result.error))
        } else {
          resolve(result.settings)
        }
      })
      worker.once('error', () => reject(new Error('Claude managed policy could not be verified')))
      worker.once('exit', () => reject(new Error('Claude managed policy reader exited')))
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}
