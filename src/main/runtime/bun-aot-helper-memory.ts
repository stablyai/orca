import { readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { readDarwinProcessFootprints } from '../memory/darwin-process-footprint'

const RSS_SAMPLE_TIMEOUT_MS = 2_000

export type HelperMemory = { memory_mb: number; memory_metric: 'pss' | 'footprint' | 'rss' }

/** PSS on Linux and footprint on macOS, else RSS. Windows has no read that is cheap enough. */
export async function readHelperMemory(pid: number): Promise<HelperMemory | undefined> {
  if (process.platform === 'linux') {
    const rollup = await readFile(`/proc/${String(pid)}/smaps_rollup`, 'utf8').catch(() => '')
    const pssKb = Number(/^Pss:\s*(\d+)\s+kB$/m.exec(rollup)?.[1])
    if (pssKb > 0) {
      return { memory_mb: Math.round(pssKb / 1024), memory_metric: 'pss' }
    }
  } else if (process.platform === 'darwin') {
    const bytes = (await readDarwinProcessFootprints())?.footprints.get(pid)
    if (bytes) {
      return { memory_mb: Math.round(bytes / 1024 ** 2), memory_metric: 'footprint' }
    }
  }
  const rssMb = await readProcessRssMb(pid)
  return rssMb === undefined ? undefined : { memory_mb: rssMb, memory_metric: 'rss' }
}

export async function readProcessRssMb(pid: number): Promise<number | undefined> {
  if (!Number.isInteger(pid) || pid <= 0 || process.platform === 'win32') {
    return undefined
  }
  if (process.platform === 'linux') {
    try {
      const status = await readFile(`/proc/${String(pid)}/status`, 'utf8')
      const match = /^VmRSS:\s*(\d+)\s+kB$/m.exec(status)
      if (!match) {
        return undefined
      }
      const rssKb = Number.parseInt(match[1], 10)
      return Number.isFinite(rssKb) && rssKb > 0 ? Math.round(rssKb / 1024) : undefined
    } catch {
      return undefined
    }
  }
  try {
    const result = await runProcess({
      program: 'ps',
      args: ['-o', 'rss=', '-p', String(pid)],
      timeoutMs: RSS_SAMPLE_TIMEOUT_MS,
      maxOutputBytes: 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
    })
    const rssKb = Number.parseInt(result.stdout.trim(), 10)
    return result.code === 0 && Number.isFinite(rssKb) && rssKb > 0
      ? Math.round(rssKb / 1024)
      : undefined
  } catch {
    return undefined
  }
}
