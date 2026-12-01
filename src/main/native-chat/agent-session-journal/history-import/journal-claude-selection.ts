import { forkProcess } from '@orca/process-host/fork-process'
import { resolve } from 'node:path'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../../../ai-vault/scan-service/session-scanner-service-env'
import type {
  ClaudeSelectedMessage,
  ClaudeSelectionReply,
  ClaudeSelectionRequest
} from './journal-claude-selection-entry'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'

export function projectClaudeSnapshot(
  entry: string,
  executable: string,
  root: string,
  flag: string | undefined,
  request: ClaudeSelectionRequest,
  locate: (message: ClaudeSelectedMessage) => number | undefined,
  signal: AbortSignal
): Promise<JournalReplacementItem[]> {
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
    let items: JournalReplacementItem[] | undefined
    let failure: Error | null = null
    const abort = () => child.kill()
    signal.addEventListener('abort', abort, { once: true })
    child.on('message', (message: ClaudeSelectionReply) => {
      if (message.kind === 'projected') {
        items = message.items
        return
      }
      const positions: number[] = []
      for (const selected of message.messages) {
        const position = locate(selected)
        if (position === undefined) {
          failure = new Error('The saved conversation has an unreadable selected message.')
          child.kill()
          return
        }
        positions.push(position)
      }
      child.send(positions, onSend)
    })
    child.on('error', (error) => {
      failure = error
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) {
        reject(signal.reason)
      } else if (code !== 0 || failure || !items) {
        reject(failure ?? new Error('The saved conversation could not be read.'))
      } else {
        resolveSelection(items)
      }
    })
    child.send(request, onSend)

    function onSend(error: Error | null) {
      if (error) {
        failure = error
        child.kill()
      }
    }
  })
}
