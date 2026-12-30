import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import { parseLsofListeningOutput } from './local-workspace-platform-port-scanner'
import { runPortScanCommand } from './port-scan-command-client'

const DARWIN_VERIFY_TIMEOUT_MS = 500
const MAX_DARWIN_BATCH_PIDS = 32

type DarwinVerifyEntry = {
  port: number
  pid: number
  socketId: string
  aborted: boolean
  resolve: (matched: boolean) => void
}

export type DarwinLsofRunner = (
  pids: readonly number[],
  deadline: number
) => Promise<{ stdout: string }>

export function createDarwinListenerVerifier(runLsof: DarwinLsofRunner): {
  verify: (port: number, pid: number, socketId: string, signal?: AbortSignal) => Promise<boolean>
} {
  let draining = false
  let pending: DarwinVerifyEntry[] = []

  const drain = async (): Promise<void> => {
    try {
      while (pending.length > 0) {
        const active = pending.filter((entry) => !entry.aborted)
        pending = []
        if (active.length === 0) {
          continue
        }
        for (const chunk of chunkEntriesByUniquePid(active, MAX_DARWIN_BATCH_PIDS)) {
          const live = chunk.filter((entry) => !entry.aborted)
          if (live.length === 0) {
            continue
          }
          const pids = [...new Set(live.map((entry) => entry.pid))]
          try {
            const { stdout } = await runLsof(pids, performance.now() + DARWIN_VERIFY_TIMEOUT_MS)
            const listeners = parseLsofListeningOutput(stdout)
            for (const entry of live) {
              const matched = listeners.some(
                (row) =>
                  row.pid === entry.pid &&
                  row.port === entry.port &&
                  row.socketId === entry.socketId
              )
              entry.resolve(matched)
            }
          } catch {
            for (const entry of live) {
              entry.resolve(false)
            }
          }
        }
      }
    } finally {
      draining = false
    }
  }

  return {
    verify(port, pid, socketId, signal) {
      if (signal?.aborted) {
        return Promise.resolve(false)
      }
      return new Promise<boolean>((resolve) => {
        let settled = false
        const entry: DarwinVerifyEntry = {
          port,
          pid,
          socketId,
          aborted: false,
          resolve: (matched) => finish(matched)
        }
        const finish = (matched: boolean): void => {
          if (settled) {
            return
          }
          settled = true
          signal?.removeEventListener('abort', onAbort)
          resolve(matched)
        }
        const onAbort = (): void => {
          entry.aborted = true
          finish(false)
        }
        signal?.addEventListener('abort', onAbort, { once: true })

        // Never join an already-running lsof (it may predate this icon fetch); batch into the next run.
        pending.push(entry)
        if (!draining) {
          draining = true
          void drain()
        }
      })
    }
  }
}

function chunkEntriesByUniquePid(
  entries: readonly DarwinVerifyEntry[],
  maxPids: number
): DarwinVerifyEntry[][] {
  const chunks: DarwinVerifyEntry[][] = []
  let current: DarwinVerifyEntry[] = []
  let pids = new Set<number>()
  for (const entry of entries) {
    if (!pids.has(entry.pid) && pids.size >= maxPids) {
      chunks.push(current)
      current = []
      pids = new Set<number>()
    }
    pids.add(entry.pid)
    current.push(entry)
  }
  if (current.length > 0) {
    chunks.push(current)
  }
  return chunks
}

export const darwinListenerVerifier = createDarwinListenerVerifier((pids, deadline) =>
  runPortScanCommand(
    '/usr/sbin/lsof',
    [
      '-O',
      ...LSOF_NONBLOCKING_ARGS,
      '-nP',
      '-a',
      '-p',
      pids.join(','),
      '-iTCP',
      '-sTCP:LISTEN',
      '-F',
      'pcnd'
    ],
    'attribution',
    undefined,
    deadline
  )
)
