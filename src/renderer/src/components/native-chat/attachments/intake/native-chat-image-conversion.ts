import { basename } from '@/lib/path'
import { translate } from '../../../../i18n/i18n'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import type { WindowsPathAccess } from '#shared/file-access/windows-path-access'
import { readRuntimeFileBytes } from '@/runtime/files/reads/runtime-paged-file-read'
import { withTimeout } from '../../../../../../shared/concurrency/promise-timeout-fallback'
import {
  isAgentConvertibleImagePath,
  type ConvertedImageDestination
} from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import type { NativeChatReservedAttachment } from './native-chat-session-attachment-drop'
import type { AgentImageConvertResponse } from './conversion/agent-image-convert.worker'

// Phone photos are a few MB; large scans stay well under this.
const CONVERTIBLE_IMAGE_MAX_BYTES = 64 * 1024 * 1024
// A 48-megapixel HEIC decodes in a few seconds; a stuck read or decoder must not hold the queue.
const CONVERSION_TIMEOUT_MS = 60_000

class PagesRefused extends Error {}

// One conversion at a time across every composer: each is a full-image decode.
let conversions: Promise<unknown> = Promise.resolve()

/** A worker per image, so a crashed or stuck decode takes nothing else with it. */
function convertInWorker(bytes: ArrayBuffer): Promise<ArrayBuffer> {
  const worker = new Worker(
    new URL('./conversion/agent-image-convert.worker.ts', import.meta.url),
    {
      type: 'module'
    }
  )
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Image conversion timed out')),
      CONVERSION_TIMEOUT_MS
    )
    worker.onmessage = ({ data }: MessageEvent<AgentImageConvertResponse>) => {
      clearTimeout(timer)
      if (data.ok) {
        resolve(data.jpeg)
      } else {
        reject(data.reason === 'pages' ? new PagesRefused() : new Error(data.error))
      }
    }
    worker.onerror = () => {
      clearTimeout(timer)
      reject(new Error('Image converter failed'))
    }
    worker.postMessage(bytes, [bytes])
  }).finally(() => worker.terminate())
}

async function convertOne(path: string, destination: ConvertedImageDestination): Promise<string> {
  // A hung mount never settles the read; past the deadline the queue moves on and the file attaches as is.
  const read = await withTimeout(
    readRuntimeFileBytes(
      { target: { kind: 'local' }, filePath: path, access: userNamedFileAccess() },
      CONVERTIBLE_IMAGE_MAX_BYTES
    ),
    CONVERSION_TIMEOUT_MS,
    { kind: 'unsupported' } as const
  )
  if (read.kind !== 'ok') {
    throw new Error('Image file is unreadable or too large')
  }
  const jpeg = await convertInWorker(read.bytes.buffer)
  return window.api.fs.saveConvertedImage({
    name: basename(path),
    bytes: new Uint8Array(jpeg),
    destination
  })
}

/** HEIC/HEIF/TIFF become JPEG copies, then attach through `attach`; one that can't converts attaches as
 *  is. Temp copies go once their upload or staging read them. */
export async function attachConvertingImages(
  picked: NativeChatReservedAttachment[],
  args: {
    destination: ConvertedImageDestination
    wsl?: WindowsPathAccess
    claimedPaths: ReadonlySet<string>
    isAbandoned: () => boolean
    attach: (
      reserved: NativeChatReservedAttachment[],
      setNotice: (notice: string | null) => void
    ) => Promise<void>
    setNotice: (notice: string | null) => void
  }
): Promise<void> {
  const refused: Record<'pages' | 'failed', string[]> = { pages: [], failed: [] }
  const converted: NativeChatReservedAttachment[] = []
  const temporary: string[] = []
  for (const entry of picked) {
    // A browser-held file (web client) has no local path to read; it attaches as picked.
    if (
      args.isAbandoned() ||
      !isAgentConvertibleImagePath(entry.path) ||
      readBrowserAttachmentFile(entry.path)
    ) {
      converted.push(entry)
      continue
    }
    const drive = entry.drive && (await entry.drive)
    if (entry.drive && !drive) {
      converted.push(entry)
      continue
    }
    const hostPath = args.wsl?.fromWindows(entry.path)
    const localPath = drive || (hostPath && args.wsl?.toWindows(hostPath)) || entry.path
    // Checked again once the queue reaches it: a closed draft must not decode or write anything.
    const run: Promise<string | null> = conversions.then(() =>
      args.isAbandoned() ? null : convertOne(localPath, args.destination)
    )
    conversions = run.catch(() => {})
    try {
      const path = await run
      converted.push(path ? { chipId: entry.chipId, path } : entry)
      if (path && args.destination === 'temp') {
        temporary.push(path)
      }
    } catch (error) {
      refused[error instanceof PagesRefused ? 'pages' : 'failed'].push(drive ?? entry.path)
      converted.push(entry)
    }
  }
  let noticed = false
  try {
    await args.attach(converted, (next) => {
      noticed ||= next !== null
      args.setNotice(next)
    })
  } finally {
    if (temporary.length > 0) {
      void window.api.fs.discardConvertedImages(temporary)
    }
  }
  const attachedNames = (paths: string[]) =>
    paths
      .filter((path) => !args.wsl?.fromWindows(path) || args.claimedPaths.has(path))
      .map((path) => basename(path))
  const pages = attachedNames(refused.pages)
  const failed = attachedNames(refused.failed)
  const notice = [
    pages.length
      ? translate(
          'components.native-chat.composer.imageConversionPages',
          '{{files}} has several pages, so it attached as a file instead of one JPEG.',
          { files: pages.join(', ') }
        )
      : '',
    failed.length
      ? translate(
          'components.native-chat.composer.imageConversionFailed',
          "Couldn't convert {{files}} to JPEG, so it attached as a file. The image may be damaged.",
          { files: failed.join(', ') }
        )
      : ''
  ]
    .filter(Boolean)
    .join(' ')
  // Last, since attaching clears notices; an attach failure's own notice wins.
  if (notice && !noticed) {
    args.setNotice(notice)
  }
}
