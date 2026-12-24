export type ChatBlockInput = {
  module: Uint8Array<ArrayBuffer>
  source: string
  language: string
  dark: boolean
}

export type ChatBlockRun = { text: string; tone: number; endByte: number }
export type ChatBlockPreview = { runs: ChatBlockRun[] } | { image: ImageData }

const PAGE_COUNT = 256
const MAX_TEXT = 64 * 1024

// The engine validates the binary. Skip section bodies by their encoded size to reject
// private memories and tables before instantiation, even on engines with multi-memory.
function checkStorage(bytes: Uint8Array): void {
  for (let i = 8; i < bytes.length;) {
    const section = bytes[i++]
    if (section === 4 || section === 5) {
      throw new Error('Use only the supplied memory')
    }
    let length = 0
    for (let shift = 0; ; shift += 7) {
      if (shift > 28 || i >= bytes.length) {
        throw new Error('Bad section length')
      }
      const byte = bytes[i++]
      length += (byte & 127) * 2 ** shift
      if (byte < 128) {
        break
      }
    }
    i += length
  }
}

/** Runs in a disposable worker. No WASI, network, DOM, host bridge or shared state. */
export async function renderChatBlock(input: ChatBlockInput): Promise<ChatBlockPreview> {
  const encoder = new TextEncoder()
  const source = encoder.encode(input.source)
  const language = encoder.encode(input.language)
  if (source.length > MAX_TEXT || language.length > 32) {
    throw new Error('Block too large')
  }
  const module = await WebAssembly.compile(input.module)
  checkStorage(input.module)
  const memory = new WebAssembly.Memory({ initial: PAGE_COUNT, maximum: PAGE_COUNT })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const runs: ChatBlockRun[] = []
  let total = 0
  let image: ImageData | undefined
  const env = {
    memory,
    text(offset: number, length: number, tone: number) {
      if (!Number.isInteger(offset) || !Number.isInteger(length)) {
        throw new Error('Invalid text range')
      }
      total += length
      if (
        image ||
        runs.length >= 1024 ||
        length < 1 ||
        total > MAX_TEXT ||
        !Number.isInteger(tone) ||
        tone < 0 ||
        tone > 5
      ) {
        throw new Error('Invalid text preview')
      }
      const text = decoder.decode(new Uint8Array(memory.buffer, offset, length))
      runs.push({ text, tone, endByte: total })
    },
    image(offset: number, width: number, height: number) {
      if (
        image ||
        runs.length ||
        !Number.isInteger(offset) ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width < 1 ||
        height < 1 ||
        width > 2048 ||
        height > 2048 ||
        width * height > 1048576
      ) {
        throw new Error('Invalid image preview')
      }
      image = new ImageData(
        new Uint8ClampedArray(memory.buffer, offset, width * height * 4).slice(),
        width,
        height
      )
    }
  }
  for (const entry of WebAssembly.Module.imports(module)) {
    if (entry.module !== 'env' || !Object.hasOwn(env, entry.name)) {
      throw new Error('Unknown import')
    }
  }
  const instance = await WebAssembly.instantiate(module, { env })
  const render = instance.exports.render
  if (typeof render !== 'function') {
    throw new Error('Missing render')
  }
  // Reserve the last two pages for input. The first is a full 64 KiB for the source.
  const start = (PAGE_COUNT - 2) * 65536
  const bytes = new Uint8Array(memory.buffer)
  bytes.set(source, start)
  bytes.set(language, start + 65536)
  render(start, source.length, Number(input.dark), start + 65536, language.length)
  if (image) {
    return { image }
  }
  if (!runs.length) {
    throw new Error('No preview')
  }
  return { runs }
}
