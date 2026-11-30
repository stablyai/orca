import { forkProcess } from '@orca/process-host/fork-process'
import { resolve } from 'node:path'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../../../ai-vault/scan-service/session-scanner-service-env'
import type {
  ClaudeSelectedMessage,
  ClaudeSelectionRequest
} from './journal-claude-selection-entry'

export function selectClaudeSnapshot(
  entry: string,
  executable: string,
  root: string,
  flag: string | undefined,
  request: ClaudeSelectionRequest,
  signal: AbortSignal
): Promise<ClaudeSelectedMessage[]> {
  signal.throwIfAborted()
  return new Promise((resolveSelection, reject) => {
    const child = forkProcess({
      modulePath: resolve(entry),
      execPath: executable,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: [],
      serialization: 'advanced',
      env: {
        ...pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, process.env, process.platform),
        ELECTRON_RUN_AS_NODE: '1',
        CLAUDE_CONFIG_DIR: root,
        CLAUDE_CODE_DISABLE_PRECOMPACT_SKIP: flag
      }
    })
    let selection: ClaudeSelectedMessage[] | undefined
    let failure: Error | null = null
    const abort = () => child.kill()
    signal.addEventListener('abort', abort, { once: true })
    child.once('message', (message: ClaudeSelectedMessage[]) => {
      selection = message
    })
    child.on('error', (error) => {
      failure = error
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) {
        reject(signal.reason)
      } else if (code !== 0 || failure || !selection) {
        reject(failure ?? new Error('The saved conversation could not be read.'))
      } else {
        resolveSelection(selection)
      }
    })
    child.send(request, (error) => {
      if (error) {
        failure = error
        child.kill()
      }
    })
  })
}
