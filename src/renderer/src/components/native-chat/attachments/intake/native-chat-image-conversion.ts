import { basename } from '@/lib/path'
import { translate } from '../../../../i18n/i18n'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { readRuntimeFileBytes } from '@/runtime/files/reads/runtime-paged-file-read'
import { isAgentConvertibleImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import type { NativeChatReservedAttachment } from './native-chat-session-attachment-drop'
import type { AgentImageConvertResponse } from './conversion/agent-image-convert-protocol'

// Phone photos are a few MB; large scans stay well under this.
const CONVERTIBLE_IMAGE_MAX_BYTES = 64 * 1024 * 1024

class PagesRefused extends Error {}

// One conversion at a time across every composer: each is a full-image decode.
let conversions: Promise<unknown> = Promise.resolve()

function convertInWorker(worker: Worker, bytes: ArrayBuffer): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<AgentImageConvertResponse>) =>
      data.ok
        ? resolve(data.jpeg)
        : reject(data.reason === 'pages' ? new PagesRefused() : new Error(data.error))
    worker.onerror = () => reject(new Error('Image converter failed'))
    worker.postMessage({ id: 0, bytes }, [bytes])
  })
}

async function convertOne(path: string, forLocalDraft: boolean, worker: Worker): Promise<string> {
  const read = await readRuntimeFileBytes(
    { target: { kind: 'local' }, filePath: path, access: userNamedFileAccess() },
    CONVERTIBLE_IMAGE_MAX_BYTES
  )
  if (read.kind !== 'ok') {
    throw new Error('Image file is unreadable or too large')
  }
  const jpeg = await convertInWorker(worker, read.bytes.buffer)
  return window.api.fs.saveConvertedImage({
    name: basename(path),
    bytes: new Uint8Array(jpeg),
    forLocalDraft
  })
}

/** HEIC/HEIF/TIFF become JPEG copies before any upload or staging; a file that can't converts attaches as is. */
export async function convertNativeChatAgentImages(
  reserved: NativeChatReservedAttachment[],
  forLocalDraft: boolean
): Promise<{ converted: NativeChatReservedAttachment[]; notice: string | null }> {
  const refused = { pages: [] as string[], failed: [] as string[] }
  const converted: NativeChatReservedAttachment[] = []
  let worker: Worker | null = null
  try {
    for (const entry of reserved) {
      // A browser-held file (web client) has no local path to read; it attaches as picked.
      if (!isAgentConvertibleImagePath(entry.path) || readBrowserAttachmentFile(entry.path)) {
        converted.push(entry)
        continue
      }
      worker ??= new Worker(
        new URL('./conversion/agent-image-convert.worker.ts', import.meta.url),
        {
          type: 'module'
        }
      )
      const run: Promise<string> = conversions.then(() =>
        convertOne(entry.path, forLocalDraft, worker!)
      )
      conversions = run.catch(() => {})
      try {
        converted.push({ ...entry, path: await run })
      } catch (error) {
        refused[error instanceof PagesRefused ? 'pages' : 'failed'].push(basename(entry.path))
        converted.push(entry)
      }
    }
  } finally {
    worker?.terminate()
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
  return { converted, notice }
}
