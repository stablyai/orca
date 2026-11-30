import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

/** Holds a Linux kernel lock only while store metadata is touched. */
export async function withCodexHistoryPublicationLock<T>(
  storeHome: string,
  job: () => Promise<T>
): Promise<T | null> {
  await mkdir(storeHome, { recursive: true })
  const child = spawn('/usr/bin/flock', ['--nonblock', join(storeHome, '.orca-history-publish.lock'), 'sh', '-c', 'printf 1; read'], {
    stdio: ['pipe', 'pipe', 'ignore']
  })
  const acquired = await new Promise<boolean>((resolve, reject) => {
    child.once('error', reject)
    child.stdout.once('data', (chunk: Buffer) => resolve(chunk.toString() === '1'))
    child.once('close', () => resolve(false))
  })
  if (!acquired) return null
  try {
    return await job()
  } finally {
    child.stdin.end()
    await new Promise<void>((resolve) => child.once('close', () => resolve()))
  }
}
