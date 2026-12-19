// The MCP Apps requests a host may offer: messages, model context, downloads and display modes.

import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'

type Params = Record<string, unknown>

export type McpAppDisplayMode = 'inline' | 'fullscreen' | 'pip'

export type McpAppDownload =
  /** The content as the app sent it: text, or base64 that saving takes as it is. */
  | { kind: 'embedded'; name: string; content: string; encoding: 'utf8' | 'base64' }
  | { kind: 'link'; name: string; uri: string }

export type McpAppHostExtras = {
  /** Sends text as the person's next message; rejects when they decline or the chat refuses it. */
  sendMessage?: (text: string, signal: AbortSignal) => Promise<'draft' | void>
  /** Replaces what this app tells the agent on its next turn. */
  updateModelContext?: (context: {
    content?: unknown[]
    structuredContent?: Params
  }) => Promise<void>
  downloadFile?: (
    files: McpAppDownload[],
    readResource: (uri: string) => Promise<unknown>,
    signal: AbortSignal
  ) => Promise<void>
  /** Answers with the mode the app now shows in. */
  requestDisplayMode?: (mode: McpAppDisplayMode) => Promise<McpAppDisplayMode>
}

export function isHttpUrl(value: unknown): value is string {
  try {
    return typeof value === 'string' && /^https?:\/\//i.test(value) && !!new URL(value).hostname
  } catch {
    return false
  }
}

export function hostAccess({
  readOnly,
  resourcesOnly,
  extras = {}
}: {
  readOnly?: boolean
  resourcesOnly?: boolean
  extras?: McpAppHostExtras
}) {
  return {
    extras: readOnly
      ? readerExtras(extras)
      : resourcesOnly
        ? { ...extras, updateModelContext: undefined }
        : extras,
    serverTools: !readOnly && !resourcesOnly,
    serverResources: !readOnly,
    accessError: readOnly
      ? 'Update the Orca host to enable app actions.'
      : 'App actions require a successful tool result.'
  }
}

// A verified older host permits local prompts, never server reads or writes.
export function readerExtras(extras: McpAppHostExtras = {}): McpAppHostExtras {
  const { sendMessage, requestDisplayMode, downloadFile } = extras
  return {
    sendMessage,
    requestDisplayMode,
    downloadFile: downloadFile
      ? async (files, readResource, signal) => {
          if (files.some((file) => file.kind === 'link')) {
            throw new Error('Update the Orca host to download linked resources.')
          }
          await downloadFile(files, readResource, signal)
        }
      : undefined
  }
}

type Reply = {
  readResource: (uri: string, signal: AbortSignal) => Promise<unknown>
  answer: (run: (signal: AbortSignal) => Promise<unknown>) => void
  fail: (code: number, message: string) => void
}

const isRecord = (value: unknown): value is Params =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function mcpAppExtraCapabilities(extras: McpAppHostExtras): Params {
  return {
    ...(extras.sendMessage ? { message: { text: {} } } : {}),
    ...(extras.updateModelContext
      ? { updateModelContext: { text: {}, structuredContent: {} } }
      : {}),
    ...(extras.downloadFile ? { downloadFile: {} } : {})
  }
}

const MAX_DOWNLOAD_NAME = 200

function downloadName(uri: unknown, name: unknown): string {
  const raw =
    typeof name === 'string' && name.trim() !== ''
      ? name
      : typeof uri === 'string'
        ? (uri.split(/[?#]/, 1)[0]?.split('/').findLast(Boolean) ?? '')
        : ''
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what a file name may not hold.
  const cleaned = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
  const safe = sliceAtCodeUnitLimit(cleaned, MAX_DOWNLOAD_NAME)
  return safe.trim() || 'download'
}

/** Embedded resources or links to them; undefined when any entry is neither. */
export function readMcpAppDownloads(contents: unknown): McpAppDownload[] | undefined {
  if (!Array.isArray(contents) || contents.length === 0 || contents.length > 16) {
    return undefined
  }
  const files: McpAppDownload[] = []
  for (const entry of contents) {
    if (isRecord(entry) && entry.type === 'resource' && isRecord(entry.resource)) {
      const { resource } = entry
      const name = downloadName(resource.uri, resource.name)
      if (typeof resource.text === 'string') {
        files.push({ kind: 'embedded', name, content: resource.text, encoding: 'utf8' })
      } else if (typeof resource.blob === 'string') {
        files.push({ kind: 'embedded', name, content: resource.blob, encoding: 'base64' })
      } else {
        return undefined
      }
    } else if (isRecord(entry) && entry.type === 'resource_link' && typeof entry.uri === 'string') {
      files.push({ kind: 'link', name: downloadName(entry.uri, entry.name), uri: entry.uri })
    } else {
      return undefined
    }
  }
  return files
}

/** Starts one of these requests; false for a method this host doesn't offer. */
export function answerMcpAppExtraRequest(
  method: string,
  params: Params,
  extras: McpAppHostExtras,
  display: { current: () => McpAppDisplayMode; appModes: () => readonly string[] | undefined },
  reply: Reply
): boolean {
  switch (method) {
    case 'ui/message': {
      if (!extras.sendMessage) {
        return false
      }
      // The SDK sends an array of content blocks; the spec text shows one block.
      const blocks: unknown[] = Array.isArray(params.content) ? params.content : [params.content]
      const texts = blocks.map((block) =>
        isRecord(block) && block.type === 'text' && typeof block.text === 'string'
          ? block.text
          : null
      )
      const text = texts.join('\n').trim()
      if (params.role !== 'user' || texts.includes(null) || text === '') {
        reply.fail(-32602, 'Only non-empty text messages from the user role are supported.')
        return true
      }
      const send = extras.sendMessage
      reply.answer((signal) =>
        send(text, signal).then((outcome) =>
          outcome === 'draft' ? { _meta: { 'orca.dev/message': 'draft' } } : {}
        )
      )
      return true
    }
    case 'ui/update-model-context': {
      if (!extras.updateModelContext) {
        return false
      }
      const { content, structuredContent } = params
      if (
        (content !== undefined && !Array.isArray(content)) ||
        (structuredContent !== undefined && !isRecord(structuredContent))
      ) {
        reply.fail(-32602, 'Model context needs content blocks or an object of structured content.')
        return true
      }
      const update = extras.updateModelContext
      reply.answer(() =>
        update({
          ...(content === undefined ? {} : { content }),
          ...(structuredContent === undefined ? {} : { structuredContent })
        }).then(() => ({}))
      )
      return true
    }
    case 'ui/download-file': {
      if (!extras.downloadFile) {
        return false
      }
      const files = readMcpAppDownloads(params.contents)
      if (!files) {
        reply.fail(-32602, 'ui/download-file needs embedded resources or resource links.')
        return true
      }
      const download = extras.downloadFile
      reply.answer((signal) =>
        download(files, (uri) => reply.readResource(uri, signal), signal).then(() => ({}))
      )
      return true
    }
    case 'ui/request-display-mode': {
      const current = display.current()
      const mode = params.mode
      const appModes = display.appModes()
      // A mode this host lacks, or the app didn't declare, keeps the current one, as the spec answers.
      if (
        !extras.requestDisplayMode ||
        (mode !== 'inline' && mode !== 'fullscreen' && mode !== 'pip') ||
        mode === current ||
        (appModes !== undefined && !appModes.includes(mode))
      ) {
        reply.answer(async () => ({ mode: current }))
        return true
      }
      const request = extras.requestDisplayMode
      reply.answer(() => request(mode).then((shown) => ({ mode: shown })))
      return true
    }
    default:
      return false
  }
}
