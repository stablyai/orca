// The files a bot's connector verbs carry, moved here, straight between this machine and the source:
// one it attaches goes from disk to the source's upload URL, and one it downloads comes from Orca
// Cloud's stream to disk. Neither passes through the host as bytes, and Orca sets no size cap.
import { randomUUID } from 'node:crypto'
import { createReadStream, openAsBlob } from 'node:fs'
import { lstat, open, realpath, stat, unlink, type FileHandle } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { isCommittedAgentSessionAttachmentPath } from '../../shared/agent-session/agent-session-attachments'
import {
  downloadFilenameLimit,
  normalizeIncomingDownloadFilename
} from '../../shared/browser/downloads/browser-download-filename'
import type { ConnectorActionArgs } from '../../shared/connector-action-contract'
import { slackHtmlUploadBytes } from '../../shared/connectors/slack-html-upload'
import { insertBoundedFilenameSuffix } from '#shared/file-names/bounded-filename-suffix'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { getWslCallerDistro, toWslCallerPath } from '../hosts/wsl-caller-distro'
import { RuntimeClientError } from '../runtime/connection/types'

/** A file to attach, as found where the bot's agent named it; its bytes are read only to send them. */
export type LocalFile = { path: string; name: string; size: number }

/** A downloaded file: where to stream its bytes from and the ticket to show (`slack read
 *  --download`), or its bytes inline as base64 (Google's, which ride inside one host request). */
export type DownloadedFile = {
  id: string
  name: string
  size?: number
  url?: string
  ticket?: string
  data?: string
  filePath?: string
}

type Fetch = typeof fetch

// A forwarded shell's files are on another machine, out of this process's reach; a WSL shell's are here.
export function refuseForwardedShell(): void {
  if (process.env.ORCA_CLI_CWD && !getWslCallerDistro()) {
    throw new RuntimeClientError(
      'invalid_environment',
      "This shell forwards orca to another machine, whose files this command can't reach. Run it from a shell on the machine that has them."
    )
  }
}

/** The file to attach, found here, where the bot's agent named it. */
export async function localFile(cwd: string, path: string): Promise<LocalFile> {
  refuseForwardedShell()
  const file = resolveCallerFilePath(path, cwd)
  // A pipe or device has no size to cut an upload slot for, and opening a pipe waits for a writer.
  const found = await stat(file).catch((error: unknown) => {
    throw error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? new RuntimeClientError('invalid_argument', `${path} doesn't exist.`)
      : error
  })
  if (!found.isFile()) {
    throw new RuntimeClientError('invalid_argument', `${basename(file)} isn't a file.`)
  }
  return { path: file, name: basename(file), size: found.size }
}

/** What stage asks for: a slot of exactly this file's size. */
export const uploadArgs = (file: LocalFile): Pick<ConnectorActionArgs, 'upload' | 'stage'> => ({
  upload: { name: file.name, size: file.size },
  stage: true
})

const UPLOAD_FAILED = (name: string) =>
  new RuntimeClientError(
    'upload_failed',
    `Slack didn't take ${name}; nothing was posted. Try again in a moment.`
  )

// Unlike an image's, a page's bytes don't say what they are, so the upload names its type.
const UPLOAD_CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.htm': 'text/html'
}

const HTML_MAX_BYTES = 10 * 1024 * 1024

/** The file's bytes to the source's upload URL, read from disk as they go; the URL itself is the
 *  credential, so nothing else is sent. A file that changed size since staging is refused, as the
 *  slot was cut for the old size. */
export async function uploadFile(
  url: string,
  file: LocalFile,
  request: Fetch = (input, init) => fetch(input, init)
): Promise<void> {
  const type = UPLOAD_CONTENT_TYPES[extname(file.name).toLowerCase()]
  let blob = await openAsBlob(file.path, type ? { type } : undefined)
  if (blob.size !== file.size) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${file.name} changed while it was being sent; nothing was posted. Send it again.`
    )
  }
  let response: Response
  try {
    if (type && blob.size <= HTML_MAX_BYTES) {
      const page = Buffer.from(await blob.arrayBuffer())
      blob = new Blob([Uint8Array.from(slackHtmlUploadBytes(file.name, page, HTML_MAX_BYTES))], {
        type
      })
    }
    response = await request(url, { method: 'POST', body: blob })
  } catch {
    throw UPLOAD_FAILED(file.name)
  }
  await response.body?.cancel().catch(() => {})
  if (!response.ok) {
    throw UPLOAD_FAILED(file.name)
  }
}

/** A new file for a download: at --out, never over what is there, or else under its own name here,
 *  numbered past any older file of that name (a stale image.png must not pass for a new one). */
async function openDownload(
  cwd: string,
  out: string | undefined,
  file: DownloadedFile
): Promise<{ path: string; handle: FileHandle }> {
  if (out !== undefined) {
    const path = resolveCallerFilePath(out, cwd)
    return { path, handle: await open(path, 'wx').catch(refuseExisting(path)) }
  }
  // A name of only dots, spaces or folders says nothing, so the file goes by its id.
  const named = /[^/\\.\s][^/\\]*$/.test(file.name)
  const name = normalizeIncomingDownloadFilename(named ? file.name : file.id, process.platform)
  const stemEnd = name.length - extname(name).length
  const limit = downloadFilenameLimit(process.platform)
  for (let n = 1; ; n++) {
    const path = resolve(
      cwd,
      n === 1 ? name : insertBoundedFilenameSuffix(name, stemEnd, `-${n}`, limit)
    )
    try {
      return { path, handle: await open(path, 'wx') }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
    }
  }
}

// Orca Cloud's own answers when it can't stream the file, as `{ error, message }`.
const DownloadErrorSchema = (body: unknown): { error: string; message?: string } | null =>
  body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
    ? {
        error: body.error,
        ...('message' in body && typeof body.message === 'string' ? { message: body.message } : {})
      }
    : null

type DownloadSource = { command: string; label: string }
const DEFAULT_DOWNLOAD_SOURCE: DownloadSource = { command: 'slack', label: 'Slack' }

async function downloadRefusal(
  response: Response,
  name: string,
  source: DownloadSource = DEFAULT_DOWNLOAD_SOURCE
): Promise<RuntimeClientError> {
  const body = DownloadErrorSchema(await response.json().catch(() => null))
  if (body?.message) {
    return new RuntimeClientError(body.error, body.message)
  }
  return response.status === 401 || response.status === 403
    ? new RuntimeClientError(
        'download_expired',
        `The link to ${name} expired; run the same \`orca ${source.command} read --download\` again.`
      )
    : new RuntimeClientError(
        'unavailable',
        `${source.label} didn't send ${name}; nothing was saved. Try again in a moment.`
      )
}

// Keep the handle open during the comparison so its inode cannot be reused.
// A symlink back to the original file is also a replacement directory entry.
async function stillOwnsDownload(path: string, handle: FileHandle): Promise<boolean> {
  const opened = await handle.stat({ bigint: true })
  const current = await lstat(path, { bigint: true })
  return current.dev === opened.dev && current.ino === opened.ino
}

/** A downloaded file, streamed from Orca Cloud to where the bot asked or beside it under its own
 *  name; never over a file, and never left half-written. Orca Cloud passes Slack's bytes through as
 *  they come; when the stream breaks off (a long download outlives one request), the rest is asked
 *  for from where it stopped, for as long as each try brings more. */
export async function saveDownload(
  cwd: string,
  out: string | undefined,
  file: DownloadedFile,
  request: Fetch = (input, init) => fetch(input, init),
  source: DownloadSource = DEFAULT_DOWNLOAD_SOURCE
): Promise<string> {
  let storedPath: string | undefined
  if (file.filePath !== undefined) {
    const resolved = await realpath(file.filePath).catch(() => null)
    if (!resolved || !isCommittedAgentSessionAttachmentPath(resolved)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Refused to read a download outside the Orca attachment store.'
      )
    }
    storedPath = resolved
  }
  const link = file.url && file.ticket ? { url: file.url, ticket: file.ticket } : undefined
  if (file.data === undefined && !storedPath && !link) {
    throw new RuntimeClientError(
      'cloud_lacks_direct_files',
      "Orca Cloud didn't send a link to the file; update Orca and try again."
    )
  }
  const { path, handle } = await openDownload(cwd, out, file)
  try {
    try {
      if (file.data !== undefined) {
        await handle.writeFile(Buffer.from(file.data, 'base64'))
      } else if (storedPath) {
        for await (const chunk of createReadStream(storedPath)) {
          await handle.writeFile(chunk)
        }
      } else if (link) {
        await streamDownload(handle, file, link, request, source)
      }
    } catch (error) {
      if (await stillOwnsDownload(path, handle).catch(() => false)) {
        await unlink(path).catch(() => {})
      }
      throw error
    }
    if (!(await stillOwnsDownload(path, handle).catch(() => false))) {
      throw new RuntimeClientError(
        'unavailable',
        'Could not confirm the download destination. Check the file before retrying.'
      )
    }
    return toWslCallerPath(path)
  } finally {
    await handle.close()
  }
}

async function streamDownload(
  handle: FileHandle,
  file: DownloadedFile,
  link: { url: string; ticket: string },
  request: Fetch,
  source: DownloadSource
): Promise<void> {
  let written = 0
  let expected: number | undefined = file.size
  for (;;) {
    const response = await request(link.url, {
      headers: {
        authorization: `Bearer ${link.ticket}`,
        ...(written > 0 ? { range: `bytes=${written}-` } : {})
      }
    }).catch(() => null)
    if (!response) {
      if (written > 0) {
        throw brokeOff(file.name, written)
      }
      throw new RuntimeClientError(
        'unavailable',
        "Orca Cloud didn't answer; nothing was saved. Try again in a moment."
      )
    }
    if (!response.ok || !response.body) {
      throw await downloadRefusal(response, file.name, source)
    }
    // A resumed try must start where the last stopped; a whole file again can't be appended.
    if (written > 0 && response.status !== 206) {
      await response.body.cancel().catch(() => {})
      throw brokeOff(file.name, written)
    }
    const total = Number(response.headers.get('x-orca-file-size') ?? Number.NaN)
    if (Number.isSafeInteger(total)) {
      expected = total
    }
    const before = written
    let ended = false
    let writing = false
    try {
      for await (const chunk of response.body) {
        writing = true
        // Unlike write, writeFile finishes a short write (a disk nearly full) or throws.
        await handle.writeFile(chunk)
        writing = false
        written += chunk.length
      }
      ended = true
    } catch (error) {
      // A disk that takes no more isn't a broken stream; asking again can't help.
      if (writing) {
        throw error
      }
      // Broken off; asked again from here below, if this try brought anything.
    }
    if (ended && (expected === undefined || written >= expected)) {
      break
    }
    if (written === before) {
      throw brokeOff(file.name, written)
    }
  }
}

const refuseExisting = (path: string) => (error: unknown) => {
  throw error instanceof Error && 'code' in error && error.code === 'EEXIST'
    ? new RuntimeClientError(
        'invalid_argument',
        `${path} already exists; pass --out with a new path.`
      )
    : error
}

/** A file read whole into one host request as base64 (Google's uploads and draft attachments, which
 *  ride inside a paired server's request), up to what that request leaves room for. */
export async function attachedFile(
  cwd: string,
  path: string,
  limit: { maxBytes: number; verb: string }
): Promise<{ name: string; data: string }> {
  const file = await localFile(cwd, path)
  const handle = await open(file.path, 'r')
  try {
    // One byte past the cap tells a file that grew since; the stat size isn't trusted.
    const buffer = Buffer.alloc(limit.maxBytes + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length)
      if (bytesRead === 0) {
        break
      }
      length += bytesRead
    }
    if (length > limit.maxBytes) {
      throw new RuntimeClientError(
        'invalid_argument',
        `${file.name} is too large; ${limit.verb} takes up to ${Math.floor(limit.maxBytes / 1024)} KB.`
      )
    }
    return { name: file.name, data: buffer.subarray(0, length).toString('base64') }
  } finally {
    await handle.close()
  }
}

const brokeOff = (name: string, written: number) =>
  new RuntimeClientError(
    'unavailable',
    `The download of ${name} broke off after ${written} bytes; nothing was saved. Try again in a moment.`
  )

/** A fresh postId for each file and post: the host's retries after a lost answer then find the
 *  first instead of making another. */
export const newPostId = (): string => randomUUID()
