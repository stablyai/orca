import { clipboard, ClipboardItem } from 'electron'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../shared/clipboard/clipboard-image'
import { CLIPBOARD_LINK_HTML_MAX_LENGTH } from '../../../shared/clipboard/clipboard-link-html'
import { macClipboardSnapshot } from './clipboard-text-for-paste'

export function nativeClipboardFormat(format: string): string {
  return `electron application/osclipboard;format="${format}"`
}

type ClipboardItems = Awaited<ReturnType<typeof clipboard.read>>

type MacClipboardSnapshot = ReturnType<typeof macClipboardSnapshot>

// Electron enumerates and fetches live data, even from an existing ClipboardItem.
async function readFormat<T>(
  mac: MacClipboardSnapshot,
  format: string,
  read: () => Promise<T>
): Promise<T> {
  if (!mac) {
    return read()
  }
  if (format !== 'types') {
    await mac.read(format)
  }
  mac.assertCurrent()
  try {
    return await read()
  } finally {
    mac.assertCurrent()
  }
}

async function readItemsBuffer(
  items: ClipboardItems,
  format: string,
  mac: MacClipboardSnapshot,
  assertByteLength?: (length: number) => void
): Promise<Buffer> {
  for (const type of [format, nativeClipboardFormat(format)]) {
    const item = items.find((entry) => entry.types.includes(type))
    if (!item) {
      continue
    }
    const blob = await readFormat(mac, format, () => item.getType(type))
    if (!(blob instanceof Blob)) {
      throw new Error('Clipboard format is not binary data')
    }
    if (assertByteLength) {
      assertByteLength(blob.size)
    } else if (blob.size > 256 * 1024) {
      return Buffer.alloc(0)
    }
    return Buffer.from(await blob.arrayBuffer())
  }
  return Buffer.alloc(0)
}

export async function writeClipboardBuffer(format: string, buffer: Buffer): Promise<void> {
  await clipboard.write([
    new ClipboardItem({ [nativeClipboardFormat(format)]: new Blob([new Uint8Array(buffer)]) })
  ])
}

export async function writeClipboardPng(buffer: Buffer): Promise<void> {
  await clipboard.write([
    new ClipboardItem({
      'image/png': new Blob([new Uint8Array(buffer)], { type: 'image/png' })
    })
  ])
}

export type ClipboardFormatReader = {
  availableFormats: () => Promise<string[]>
  readBuffer: (format: string, assertByteLength?: (length: number) => void) => Promise<Buffer>
  has: (format: string) => Promise<boolean>
  readHtml: () => Promise<string>
  hasFileList?: () => Promise<boolean>
}

/** Reads the clipboard at most once per request: each read() re-enumerates every native format. */
export function clipboardFormatSnapshot(expectedChangeCount?: number): ClipboardFormatReader & {
  clipboardChangeCount?: number
  readText: () => Promise<string>
} {
  const mac = macClipboardSnapshot(expectedChangeCount)
  let items: Promise<ClipboardItems> | null = null
  let fallback: string[] | undefined
  const enumerate = async (): Promise<ClipboardItems> => {
    const types = await mac?.read('types')
    if (types) {
      const names: unknown = JSON.parse(types)
      if (Array.isArray(names)) {
        fallback = names.filter((name): name is string => typeof name === 'string')
      }
      return []
    }
    return readFormat(mac, 'types', () => clipboard.read())
  }
  const read = (): Promise<ClipboardItems> => (items ??= enumerate())
  const fetchBuffer = async (
    format: string,
    assertByteLength?: (length: number) => void
  ): Promise<Buffer> => {
    const entries = await read()
    if (!fallback || !mac) {
      return readItemsBuffer(entries, format, mac, assertByteLength)
    }
    // If the bookmark failed, use the other native flavors without asking for it again.
    if (!fallback.includes(format)) {
      return Buffer.alloc(0)
    }
    // The link limit counts UTF-16 units. Each can require up to three UTF-8 bytes.
    const textLimit = format === 'public.html' ? 3 * CLIPBOARD_LINK_HTML_MAX_LENGTH : 256 * 1024
    const raw = await mac.readBuffer(
      format,
      assertByteLength ? CLIPBOARD_IMAGE_MAX_SOURCE_BYTES : textLimit
    )
    if (typeof raw === 'number') {
      assertByteLength?.(raw)
      return Buffer.alloc(0)
    }
    return raw
  }
  // getType() fetches from the pasteboard each call; a paste probes the same file-list formats twice.
  const unboundedReads = new Map<string, Promise<Buffer>>()
  return {
    clipboardChangeCount: mac?.changeCount,
    readText: () => (mac ? mac.read('text') : clipboard.readText()),
    // A plain text paste need not wait for an unrelated bookmark during Electron's type probe.
    hasFileList: mac ? async () => !!(await mac.read('fileType')) : undefined,
    availableFormats: async () => {
      const entries = await read()
      return fallback?.map(nativeClipboardFormat) ?? entries.flatMap((item) => item.types)
    },
    readBuffer: async (format, assertByteLength) => {
      if (assertByteLength) {
        return fetchBuffer(format, assertByteLength)
      }
      let buffer = unboundedReads.get(format)
      if (!buffer) {
        buffer = fetchBuffer(format)
        unboundedReads.set(format, buffer)
      }
      return buffer
    },
    // Electron's has() is membership in this same type list, enumerated again.
    has: async (format) => {
      const entries = await read()
      return (
        fallback?.includes(format) ??
        entries.some((item) => item.types.includes(nativeClipboardFormat(format)))
      )
    },
    readHtml: async () => {
      const entries = await read()
      if (fallback) {
        return (await fetchBuffer('public.html')).toString('utf8')
      }
      const item = entries.find((entry) => entry.types.includes('text/html'))
      if (!item) {
        return ''
      }
      const html = await readFormat(mac, 'text/html', () => item.getType('text/html'))
      return html.text()
    }
  }
}
