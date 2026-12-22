import { ProxyContext, type TypstCompilerBuilder } from '@myriaddreamin/typst-ts-web-compiler'

const REGISTRY = 'https://packages.typst.org/preview'
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/
const DOWNLOAD_TIMEOUT_MS = 15_000
// A block can make up package names in a loop.
const MAX_REQUESTS_PER_DRAW = 24
const MAX_DOWNLOAD_BYTES = 16_000_000
const MAX_UNPACKED_BYTES = 96_000_000

type PackageSpec = { namespace: string; name: string; version: string }

export type TypstPackages = {
  startDraw: () => void
  /** Why a package did not come when it may come next time; the compiler remembers it as missing. */
  failure: () => string | null
}

/** Lets blocks import from Typst's public registry. Their reads see unpacked packages and nothing
 *  else. `onDownload` runs before and after each download, which holds up the compiler. */
export async function addTypstPackages(
  builder: TypstCompilerBuilder,
  onDownload: (state: 'started' | 'ended') => void
): Promise<TypstPackages> {
  const files = new Map<string, Uint8Array>()
  const roots = new Map<string, string | undefined>()
  const unpacker = new ProxyContext({})
  const unpackedAt = new Date(0)
  let unpackedBytes = 0
  let requests = 0
  let failure: string | null = null

  const unpack = (root: string, archive: Uint8Array): void => {
    unpacker.untar(archive, (path: string, data: Uint8Array) => {
      unpackedBytes += data.length
      if (unpackedBytes > MAX_UNPACKED_BYTES) {
        throw new Error('too large')
      }
      files.set(`${root}/${path}`, data.slice())
    })
  }

  const resolve = ({ namespace, name, version }: PackageSpec): string | undefined => {
    if (namespace !== 'preview' || !NAME.test(name) || !VERSION.test(version)) {
      return undefined
    }
    const id = `${name}-${version}`
    if (roots.has(id)) {
      return roots.get(id)
    }
    requests += 1
    if (requests > MAX_REQUESTS_PER_DRAW) {
      failure ??= 'it imports too many packages'
      return undefined
    }
    onDownload('started')
    try {
      const archive = download(`${REGISTRY}/${id}.tar.gz`)
      const root = archive && `/packages/${id}`
      if (archive && root) {
        unpack(root, archive)
      }
      roots.set(id, root)
      return root
    } catch {
      failure ??= `the package ${name} ${version} could not be downloaded`
      return undefined
    } finally {
      onDownload('ended')
    }
  }

  const context = {}
  await builder.set_access_model(
    context,
    (path: string) => (files.has(path) ? unpackedAt : undefined),
    (path: string) => files.has(path),
    (path: string) => path,
    (path: string) => files.get(path)
  )
  await builder.set_package_registry(context, resolve)
  return {
    startDraw: () => {
      requests = 0
      failure = null
    },
    failure: () => failure
  }
}

/** Synchronous, as the compiler waits for its answer; only a worker may do this. Undefined when the
 *  registry has no such package. The browser's cache keeps archives between runs. A synchronous
 *  request can't be cut off by size, so until it ends only the timeout bounds it. */
function download(url: string): Uint8Array | undefined {
  const request = new XMLHttpRequest()
  request.open('GET', url, false)
  request.responseType = 'arraybuffer'
  request.timeout = DOWNLOAD_TIMEOUT_MS
  request.send()
  if (request.status === 404) {
    return undefined
  }
  const body = request.response
  if (request.status !== 200 || !(body instanceof ArrayBuffer)) {
    throw new Error(`status ${request.status}`)
  }
  if (body.byteLength > MAX_DOWNLOAD_BYTES) {
    throw new Error('too large')
  }
  return new Uint8Array(body)
}
