import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor'

type Download = ElectronHttpExecutor['download']
type Options = Parameters<Download>[2]
type FetchRange = (url: string, init: RequestInit) => Promise<Response>

const installed = new WeakSet<ElectronHttpExecutor>()

function isExecutor(value: unknown): value is ElectronHttpExecutor {
  return (
    typeof value === 'object' &&
    value !== null &&
    'download' in value &&
    typeof value.download === 'function'
  )
}

// The pinned electron-updater clears pending/ on failure. Keep one content-addressed
// partial beside it. Never use a signed redirect URL as the cache identity.
export function enableResume(updater: object, fetchRange: FetchRange): void {
  const executor = 'httpExecutor' in updater ? updater.httpExecutor : null
  if (!isExecutor(executor) || installed.has(executor)) {
    return
  }
  installed.add(executor)
  const original = executor.download.bind(executor)
  executor.download = async (url, destination, options) => {
    const digest = options.sha512
    const pending = dirname(destination)
    if (
      url.protocol !== 'https:' ||
      !digest ||
      !/^[A-Za-z0-9+/]{86}==$/.test(digest) ||
      (!pending.endsWith('/pending') && !pending.endsWith('\\pending'))
    ) {
      return original(url, destination, options)
    }
    const root = dirname(pending)
    const key = `orca-${createHash('sha256').update(digest).digest('hex')}.part`
    const partial = join(root, key)
    for (const name of await readdir(root).catch(() => [])) {
      if (name !== key && /^orca-[a-f0-9]{64}\.part$/.test(name)) {
        await rm(join(root, name)).catch(() => undefined)
      }
    }
    const saved = await lstat(partial).catch(() => null)
    if (saved?.isFile() && saved.size > 0) {
      if (await resume(url, partial, saved.size, digest, options, fetchRange)) {
        await rename(partial, destination)
        return destination
      }
      await rm(partial, { force: true })
    }
    try {
      return await original(url, destination, options)
    } catch (error) {
      if (
        !options.cancellationToken.cancelled &&
        !(error instanceof Error && 'code' in error && error.code === 'ERR_CHECKSUM_MISMATCH')
      ) {
        await rename(destination, partial).catch(() => undefined)
      }
      throw error
    }
  }
}

async function resume(
  url: URL,
  path: string,
  offset: number,
  digest: string,
  options: Options,
  fetchRange: FetchRange
): Promise<boolean> {
  const token = options.cancellationToken
  const controller = new AbortController()
  const cancel = (): void => controller.abort()
  token.once('cancel', cancel)
  if (token.cancelled) {
    cancel()
  }
  const timer = setTimeout(cancel, 60_000)
  try {
    const headers = new Headers()
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      if (value !== undefined) {
        headers.set(name, String(value))
      }
    }
    headers.set('Range', `bytes=${offset}-`)
    const response = await fetchRange(url.href, { headers, signal: controller.signal })
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
    const total = Number(match?.[3])
    if (
      response.status !== 206 ||
      !response.body ||
      !match ||
      Number(match[1]) !== offset ||
      Number(match[2]) !== total - 1 ||
      !Number.isSafeInteger(total) ||
      total <= offset ||
      !['identity', null].includes(response.headers.get('content-encoding'))
    ) {
      await response.body?.cancel().catch(() => undefined)
      return false
    }
    let transferred = offset
    let previous = offset
    const started = Date.now()
    let last = started
    function report(): void {
      const now = Date.now()
      options.onProgress?.({
        total,
        transferred,
        delta: transferred - previous,
        percent: (100 * transferred) / total,
        bytesPerSecond: Math.round(((transferred - offset) * 1000) / Math.max(1, now - started))
      })
      previous = transferred
      last = now
    }
    report()
    const reader = response.body.getReader()
    async function* chunks(): AsyncGenerator<Uint8Array> {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          return
        }
        timer.refresh()
        transferred += value.byteLength
        if (transferred > total) {
          return
        }
        yield value
        if (transferred < total && Date.now() - last >= 500) {
          report()
        }
      }
    }
    await pipeline(chunks(), createWriteStream(path, { flags: 'a' }), { signal: controller.signal })
    if (transferred !== total) {
      // A clean EOF with the wrong byte count is invalid. Transport errors above
      // still reject the pipeline so another retry can use the saved prefix.
      return false
    }
    clearTimeout(timer)
    const hash = createHash('sha512')
    for await (const chunk of createReadStream(path, { signal: controller.signal })) {
      hash.update(chunk)
    }
    if (hash.digest('base64') !== digest) {
      return false
    }
    report()
    return true
  } finally {
    clearTimeout(timer)
    controller.abort()
    token.removeListener('cancel', cancel)
  }
}
