/** Runs in the Bun program: prints its path once the reader's worker answered from SQLite. */
import process from 'node:process'
import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import type { OpenCodeSqliteWorkerRequest } from './session-scanner-opencode-sqlite-worker-protocol'

const CHECK_LIMIT_MS = 10_000

setTimeout(() => process.exit(1), CHECK_LIMIT_MS)
const worker = spawnWorkerThread(process.argv[1] ?? '', { name: 'orca-opencode-sqlite-reader' })
worker.on('error', () => process.exit(1))
worker.on('exit', () => process.exit(1))
worker.on('message', (line: string) => {
  const response: unknown = JSON.parse(line)
  const answered =
    typeof response === 'object' && response !== null && 'ok' in response && response.ok === true
  process.stdout.write(answered ? `${process.execPath}\n` : '', () =>
    process.exit(answered ? 0 : 1)
  )
})
worker.postMessage({
  id: 1,
  kind: 'stored-session-ids',
  dbPath: ':memory:',
  sessionIds: ['check']
} satisfies OpenCodeSqliteWorkerRequest)
