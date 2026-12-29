import { createReadStream, createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { parentPort, workerData } from 'node:worker_threads'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'
import type { SpeechMigrationFile } from './speech-migration-file'
import { verifySpeechModelFile } from './speech-model-file-verification'

installWorkerSendLedger('orca-speech-migration')

async function prepare({ path, digest, source }: SpeechMigrationFile, signal: AbortSignal) {
  if (source) {
    await rm(path, { force: true })
    signal.throwIfAborted()
    await pipeline(
      createReadStream(source),
      createWriteStream(path, { flags: 'wx', mode: 0o600 }),
      { signal }
    )
  }
  await verifySpeechModelFile(path, digest, signal)
}

if (parentPort) {
  const port = parentPort
  const controller = new AbortController()
  port.once('message', () => controller.abort())
  void prepare(workerData, controller.signal)
    .then(
      () => port.postMessage(true),
      (error: unknown) => port.postMessage(String(error))
    )
    .finally(() => port.close())
}
