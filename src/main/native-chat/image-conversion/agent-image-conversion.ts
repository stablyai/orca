// HEIC/HEIF/TIFF to JPEG for chat attachments: Chromium can't show them and agents won't take them inline.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Worker } from 'node:worker_threads'
import {
  AGENT_IMAGE_MAX_LONG_EDGE,
  CLIPBOARD_IMAGE_MAX_PIXELS
} from '../../../shared/clipboard/clipboard-image'
import { detectImageFileExtension } from '../../../shared/file-content/image-file-signature'
import type { AgentImageConversionResult } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import { shellInertFileName } from '../../window/clipboard/clipboard-image-temp-file'
import { nativeChatPasteFolder } from '../paste-files/native-chat-paste-files'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { TiffToJpegRequest, TiffToJpegResponse } from './tiff-to-jpeg-worker-protocol'

const execFileAsync = promisify(execFile)
const SIPS = '/usr/bin/sips'
const CONVERSION_TIMEOUT_MS = 60_000
// A 32-megapixel TIFF is about 128 MB uncompressed; HEIC photos are a few MB.
const MAX_SOURCE_BYTES = 256 * 1024 * 1024

class ConversionRefused extends Error {
  constructor(readonly reason: 'unsupported' | 'pages') {
    super(reason)
  }
}

/** sips renders a truncated HEIC as a black image and exits 0, so require every top-level box to fit. */
export async function assertIsoMediaBoxesComplete(filePath: string, size: number): Promise<void> {
  const file = await open(filePath, 'r')
  try {
    const header = Buffer.alloc(16)
    let offset = 0
    for (let boxes = 0; offset < size; boxes += 1) {
      const { bytesRead } = await file.read(header, 0, 16, offset)
      if (bytesRead < 8 || boxes > 1024) {
        throw new Error('Image file is truncated')
      }
      const short = header.readUInt32BE(0)
      const length =
        short === 1 && bytesRead >= 16 ? Number(header.readBigUInt64BE(8)) : short || size - offset
      if (length < 8 || offset + length > size) {
        throw new Error('Image file is truncated')
      }
      offset += length
    }
  } finally {
    await file.close()
  }
}

/** A TIFF whose first directory links to another holds more pages than one JPEG can carry. */
async function tiffHasSeveralPages(filePath: string): Promise<boolean> {
  const file = await open(filePath, 'r')
  try {
    const header = Buffer.alloc(8)
    await file.read(header, 0, 8, 0)
    const little = header.toString('latin1', 0, 2) === 'II'
    const first = little ? header.readUInt32LE(4) : header.readUInt32BE(4)
    const count = Buffer.alloc(2)
    await file.read(count, 0, 2, first)
    const entries = little ? count.readUInt16LE(0) : count.readUInt16BE(0)
    const next = Buffer.alloc(4)
    const { bytesRead } = await file.read(next, 0, 4, first + 2 + entries * 12)
    return bytesRead === 4 && (little ? next.readUInt32LE(0) : next.readUInt32BE(0)) !== 0
  } finally {
    await file.close()
  }
}

async function sipsPixelSize(filePath: string): Promise<{ width: number; height: number }> {
  const { stdout } = await execFileAsync(
    SIPS,
    ['-g', 'pixelWidth', '-g', 'pixelHeight', filePath],
    { timeout: CONVERSION_TIMEOUT_MS }
  )
  const width = Number(/pixelWidth:\s*(\d+)/.exec(stdout)?.[1])
  const height = Number(/pixelHeight:\s*(\d+)/.exec(stdout)?.[1])
  if (!(width > 0 && height > 0) || width * height > CLIPBOARD_IMAGE_MAX_PIXELS) {
    throw new Error('Image is empty or too large')
  }
  return { width, height }
}

/** macOS's own decoder (ImageIO) via sips, in a child process so main stays free. */
async function convertWithSips(sourcePath: string, outputPath: string): Promise<void> {
  const { width, height } = await sipsPixelSize(sourcePath)
  await execFileAsync(
    SIPS,
    [
      '-s',
      'format',
      'jpeg',
      '-s',
      'formatOptions',
      '85',
      // sips also upscales, so resample only images over the edge.
      ...(Math.max(width, height) > AGENT_IMAGE_MAX_LONG_EDGE
        ? ['--resampleHeightWidthMax', String(AGENT_IMAGE_MAX_LONG_EDGE)]
        : []),
      sourcePath,
      '--out',
      outputPath
    ],
    { timeout: CONVERSION_TIMEOUT_MS }
  )
}

let tiffQueue: WorkerThreadRequestQueue<TiffToJpegRequest, TiffToJpegResponse> | null = null

function createTiffWorker(): Worker {
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'tiff-to-jpeg-worker-entry.js'
  )
  if (!existsSync(entry)) {
    throw new Error(`TIFF conversion worker entry not found: ${entry}`)
  }
  return spawnWorkerThread(entry, { name: 'orca-tiff-to-jpeg' })
}

async function convertTiffInWorker(sourcePath: string, outputPath: string): Promise<void> {
  tiffQueue ??= new WorkerThreadRequestQueue({
    factory: createTiffWorker,
    idleTeardownMs: 10_000,
    maxConsecutiveDeaths: 3,
    createUnavailableError: (message) => new Error(`TIFF converter unavailable: ${message}`),
    describeTimeout: (timeoutMs) => `TIFF conversion timed out after ${timeoutMs / 1000}s`,
    describeExit: (code) => `TIFF converter exited with code ${code}`,
    describeCrashLoop: (error) => `TIFF converter crashed repeatedly: ${error}`,
    onUnavailable: (error) => console.warn('[chat-images] TIFF worker unavailable:', error)
  })
  const response = await tiffQueue.dispatch(
    (id) => ({ id, sourcePath, outputPath }),
    CONVERSION_TIMEOUT_MS
  )
  if (!response.ok) {
    throw new Error(response.error)
  }
}

async function readSignature(filePath: string): Promise<Buffer> {
  const file = await open(filePath, 'r')
  try {
    const header = Buffer.alloc(16)
    const { bytesRead } = await file.read(header, 0, 16, 0)
    return header.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

// One conversion at a time across every intake: each is a full-image decode.
let conversions: Promise<unknown> = Promise.resolve()

/** A JPEG copy named after the source: in the paste folder for a local draft, else in OS temp. */
export function convertImageForAgent(
  sourcePath: string,
  forLocalDraft: boolean,
  platform: NodeJS.Platform = process.platform
): Promise<AgentImageConversionResult> {
  const run = conversions.then(() => convertOne(sourcePath, forLocalDraft, platform))
  conversions = run.catch(() => {})
  return run
}

async function convertOne(
  sourcePath: string,
  forLocalDraft: boolean,
  platform: NodeJS.Platform
): Promise<AgentImageConversionResult> {
  const root = forLocalDraft ? nativeChatPasteFolder() : getAppEnvironment().getPath('temp')
  const folder = path.join(root, `orca-paste-${randomUUID()}`)
  try {
    const { size, isFile } = await stat(sourcePath).then((s) => ({
      size: s.size,
      isFile: s.isFile()
    }))
    if (!isFile || size === 0 || size > MAX_SOURCE_BYTES) {
      throw new Error('Image file is empty or too large')
    }
    const kind = detectImageFileExtension(await readSignature(sourcePath))
    const name = shellInertFileName(
      `${path.basename(sourcePath, path.extname(sourcePath)) || 'image'}.jpg`
    )
    const outputPath = path.join(folder, name)
    await mkdir(folder, { recursive: true })
    if (kind === 'heic' || kind === 'heif') {
      if (platform !== 'darwin') {
        throw new ConversionRefused('unsupported')
      }
      await assertIsoMediaBoxesComplete(sourcePath, size)
      await convertWithSips(sourcePath, outputPath)
    } else if (kind === 'tiff') {
      if (await tiffHasSeveralPages(sourcePath)) {
        throw new ConversionRefused('pages')
      }
      await (platform === 'darwin'
        ? convertWithSips(sourcePath, outputPath)
        : convertTiffInWorker(sourcePath, outputPath))
    } else {
      throw new Error('Not a HEIC, HEIF or TIFF image')
    }
    if ((await stat(outputPath)).size === 0) {
      throw new Error('Image conversion produced no data')
    }
    return { ok: true, path: outputPath }
  } catch (error) {
    await rm(folder, { recursive: true, force: true }).catch(() => {})
    if (error instanceof ConversionRefused) {
      return { ok: false, reason: error.reason }
    }
    console.warn('[chat-images] Image conversion failed:', error)
    return { ok: false, reason: 'failed' }
  }
}
