import { forkProcess } from '@orca/process-host/fork-process'
import { join, resolve } from 'node:path'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../../../ai-vault/scan-service/session-scanner-service-env'
import { currentWorkerEntryLayout } from '../../../worker-threads/worker-thread-entry-path'
import { restoreJournalSqlFailure, type JournalSqlFailure } from '../journal-sql-failure'
import type { AdoptedTranscriptSource } from './adopted-transcript-source'
import type { AdoptedSourceWitness } from './journal-adopted-source-witness'
import { admitClaudeImportPreparation } from './journal-claude-import-admission'

export type ClaudeImportWorkerInput = {
  path: string
  directory: string
  sessionId: string
  source?: AdoptedTranscriptSource
  precompactFlag?: string
}

export type ClaudeImportChildCommand =
  | ({
      type: 'start'
      selectionEntry: string
    } & ClaudeImportWorkerInput)
  | { type: 'abort' }
  | { type: 'prove' }
  | { type: 'close' }

export type ClaudeImportChildReply =
  | { type: 'prepared'; encodedItems: Uint8Array }
  | { type: 'proved'; witness: AdoptedSourceWitness }
  | { type: 'failed'; error: JournalSqlFailure }

export type PreparedClaudeImport = {
  encodedItems: Uint8Array
  prove: () => Promise<AdoptedSourceWitness>
  close: () => Promise<void>
}

export async function prepareClaudeImport(
  input: ClaudeImportWorkerInput,
  signal?: AbortSignal,
  entries = claudeImportChildEntries()
): Promise<PreparedClaudeImport> {
  signal?.throwIfAborted()
  const releasePreparation = await admitClaudeImportPreparation(signal)
  let child: ReturnType<typeof forkProcess> | undefined
  try {
    child = forkProcess({
      modulePath: resolve(entries.child),
      execPath: process.execPath,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: [],
      serialization: 'advanced',
      env: {
        ...pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, process.env, process.platform),
        ELECTRON_RUN_AS_NODE: '1'
      }
    })
  } catch (error) {
    releasePreparation()
    throw error
  }
  const activeChild = child
  const exited = Promise.withResolvers<void>()
  let pending = Promise.withResolvers<ClaudeImportChildReply>()
  let finished = false
  const send = (command: ClaudeImportChildCommand) => {
    if (!finished && activeChild.connected) {
      activeChild.send(command, (error) => {
        if (error) {
          pending.reject(error)
        }
      })
    }
  }
  const abort = () => send({ type: 'abort' })
  signal?.addEventListener('abort', abort, { once: true })
  activeChild.on('message', (message: ClaudeImportChildReply) => pending.resolve(message))
  activeChild.on('error', (error) => pending.reject(error))
  activeChild.once('close', () => {
    finished = true
    signal?.removeEventListener('abort', abort)
    pending.reject(new Error('The saved conversation reader stopped.'))
    exited.resolve()
  })
  try {
    send({ type: 'start', ...input, selectionEntry: entries.selection })
    const prepared = await readReply(pending.promise, 'prepared')
    releasePreparation()
    return {
      encodedItems: prepared.encodedItems,
      async prove() {
        signal?.throwIfAborted()
        if (finished) {
          throw new Error('The saved conversation reader stopped.')
        }
        pending = Promise.withResolvers<ClaudeImportChildReply>()
        send({ type: 'prove' })
        return (await readReply(pending.promise, 'proved')).witness
      },
      close
    }
  } catch (error) {
    releasePreparation()
    await close()
    signal?.throwIfAborted()
    throw error
  }

  async function close() {
    if (!finished) {
      send({ type: 'close' })
      await exited.promise
    }
  }
}

async function readReply<Type extends 'prepared' | 'proved'>(
  pending: Promise<ClaudeImportChildReply>,
  type: Type
): Promise<Extract<ClaudeImportChildReply, { type: Type }>> {
  const reply = await pending
  if (reply.type === 'failed') {
    throw restoreJournalSqlFailure(reply.error)
  }
  if (reply.type !== type) {
    throw new Error('Unexpected saved conversation reader reply.')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the discriminator has been checked above.
  return reply as Extract<ClaudeImportChildReply, { type: Type }>
}

function claudeImportChildEntries() {
  const layout = currentWorkerEntryLayout(__dirname)
  const resolveEntry = (name: string) =>
    layout.isPackaged && layout.resourcesPath
      ? join(layout.resourcesPath, 'app.asar.unpacked', 'out', 'main', name)
      : join(layout.moduleDir, name)
  return {
    child: resolveEntry('journal-claude-import-child-entry.js'),
    selection: resolveEntry('journal-claude-selection-entry.js')
  }
}
