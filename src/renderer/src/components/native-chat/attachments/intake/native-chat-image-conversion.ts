import { basename } from '@/lib/path'
import { translate } from '../../../../i18n/i18n'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { readRuntimeFileBytes } from '@/runtime/files/reads/runtime-paged-file-read'
import {
  isAgentConvertibleImagePath,
  type ConvertedImageDestination
} from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import type { NativeChatReservedAttachment } from './native-chat-session-attachment-drop'
import type { AgentImageConvertResponse } from './conversion/agent-image-convert-protocol'

// Phone photos are a few MB; large scans stay well under this.
const CONVERTIBLE_IMAGE_MAX_BYTES = 64 * 1024 * 1024
// A 48-megapixel HEIC decodes in a few seconds; a stuck decoder must not hold the queue.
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
    worker.postMessage({ id: 0, bytes }, [bytes])
  }).finally(() => worker.terminate())
}

async function convertOne(path: string, destination: ConvertedImageDestination): Promise<string> {
  const read = await readRuntimeFileBytes(
    { target: { kind: 'local' }, filePath: path, access: userNamedFileAccess() },
    CONVERTIBLE_IMAGE_MAX_BYTES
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

/** HEIC/HEIF/TIFF become JPEG copies before any upload or staging; a file that can't converts attaches as is.
 *  `temporary` lists copies in temp that the caller discards once its upload or staging settled. */
async function convertNativeChatAgentImages(
  reserved: NativeChatReservedAttachment[],
  destination: ConvertedImageDestination,
  isAbandoned: () => boolean
): Promise<{
  converted: NativeChatReservedAttachment[]
  temporary: string[]
  notice: string | null
}> {
  const refused = { pages: [] as string[], failed: [] as string[] }
  const converted: NativeChatReservedAttachment[] = []
  const temporary: string[] = []
  for (const entry of reserved) {
    // A browser-held file (web client) has no local path to read; it attaches as picked.
    if (
      isAbandoned() ||
      !isAgentConvertibleImagePath(entry.path) ||
      readBrowserAttachmentFile(entry.path)
    ) {
      converted.push(entry)
      continue
    }
    // Checked again once the queue reaches it: a closed draft must not decode or write anything.
    const run: Promise<string | null> = conversions.then(() =>
      isAbandoned() ? null : convertOne(entry.path, destination)
    )
    conversions = run.catch(() => {})
    try {
      const path = await run
      converted.push(path ? { ...entry, path } : entry)
      if (path && destination === 'temp') {
        temporary.push(path)
      }
    } catch (error) {
      refused[error instanceof PagesRefused ? 'pages' : 'failed'].push(basename(entry.path))
      converted.push(entry)
    }
  }
  const { pages, failed } = refused
  const notice = pages.length
    ? translate(
        'components.native-chat.composer.imageConversionPages',
        '{{files}} has several pages, so it attached as a file instead of one JPEG.',
        { files: pages.join(', ') }
      )
    : failed.length
      ? translate(
          'components.native-chat.composer.imageConversionFailed',
          "Couldn't convert {{files}} to JPEG, so it attached as a file. The image may be damaged.",
          { files: failed.join(', ') }
        )
      : null
  return { converted, temporary, notice }
}

/** Converts, then attaches through `attach`; temp copies go once their upload or staging read them. */
export async function attachConvertingImages(
  picked: NativeChatReservedAttachment[],
  args: {
    destination: ConvertedImageDestination
    isAbandoned: () => boolean
    attach: (
      reserved: NativeChatReservedAttachment[],
      setNotice: (notice: string | null) => void
    ) => Promise<void>
    setNotice: (notice: string | null) => void
  }
): Promise<void> {
  const { converted, temporary, notice } = await convertNativeChatAgentImages(
    picked,
    args.destination,
    args.isAbandoned
  )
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
  // Last, since attaching clears notices; an attach failure's own notice wins.
  if (notice && !noticed) {
    args.setNotice(notice)
  }
}
