import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, mkdir, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import process from 'node:process'
import {
  getReleaseRepoForChannel,
  getVersionChannel,
  MAIN_RELEASE_REPO,
  normalizeTagToVersion
} from '../../shared/updater/release-channel'

export function bunAotRuntimeDownloadUrl(
  appVersion: string,
  platform: 'darwin' | 'linux' | 'win32',
  arch: 'arm64' | 'x64'
): string {
  const override = process.env.ORCA_BUN_AOT_RUNTIME_URL?.trim()
  if (override) {
    return override
  }
  const channel = getVersionChannel(appVersion)
  const repo = channel ? getReleaseRepoForChannel(channel) : MAIN_RELEASE_REPO
  const normalizedVersion = normalizeTagToVersion(appVersion)
  const exeSuffix = platform === 'win32' ? '.exe' : ''
  return `https://github.com/${repo}/releases/download/v${normalizedVersion}/orca-runtime-${platform}-${arch}${exeSuffix}`
}

export async function downloadAndVerifyBunAotBinary(options: {
  url: string
  installPath: string
  signal: AbortSignal
  onProgress: (downloadedBytes: number, totalBytes: number | null) => void
  onVerifying: (downloadedBytes: number, totalBytes: number | null) => void
}): Promise<{ downloadedBytes: number; totalBytes: number }> {
  const { url, installPath, signal, onProgress, onVerifying } = options
  const tmpPath = `${installPath}.download.tmp`

  await mkdir(dirname(installPath), { recursive: true })
  await rm(tmpPath, { force: true })

  try {
    const response = await fetch(url, { signal, redirect: 'follow' })
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${String(response.status)} downloading ${url}`)
    }
    const contentLength = Number(response.headers.get('content-length') ?? '')
    const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null
    onProgress(0, totalBytes)

    const hash = createHash('sha256')
    const out = createWriteStream(tmpPath)
    const reader = response.body.getReader()
    let downloadedBytes = 0

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        if (value && value.byteLength > 0) {
          downloadedBytes += value.byteLength
          hash.update(value)
          if (!out.write(value)) {
            await new Promise<void>((resolve) => out.once('drain', resolve))
          }
          onProgress(downloadedBytes, totalBytes)
        }
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        out.end((err?: Error | null) => (err ? reject(err) : resolve()))
      })
    }

    onVerifying(downloadedBytes, totalBytes)
    const expectedSha = await fetchOptionalSha256(`${url}.sha256`, signal)
    const actualSha = hash.digest('hex')
    if (expectedSha && expectedSha !== actualSha) {
      throw new Error(
        `Checksum mismatch (expected ${expectedSha.slice(0, 12)}, got ${actualSha.slice(0, 12)})`
      )
    }

    if (process.platform !== 'win32') {
      await chmod(tmpPath, 0o755)
    }
    await rename(tmpPath, installPath)

    return { downloadedBytes, totalBytes: totalBytes ?? downloadedBytes }
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
}

async function fetchOptionalSha256(url: string, signal: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(url, { signal, redirect: 'follow' })
    if (!res.ok) {
      return null
    }
    const text = (await res.text()).trim()
    const match = /^([a-fA-F0-9]{64})\b/.exec(text)
    return match ? match[1].toLowerCase() : null
  } catch {
    return null
  }
}
