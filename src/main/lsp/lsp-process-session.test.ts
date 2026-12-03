import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LspProcessSession } from './lsp-process-session'
import type { LspDiagnostic } from '../../shared/lsp-types'

function buildFakeLspServer(handlerSource: string): string {
  return String.raw`
let buffer = Buffer.alloc(0)

function send(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  process.stdout.write('Content-Length: ' + body.length + '\r\n\r\n')
  process.stdout.write(body)
}

${handlerSource}

process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk])
  while (true) {
    const headerEnd = buffer.indexOf('\r\n\r\n')
    if (headerEnd === -1) break
    const header = buffer.subarray(0, headerEnd).toString('utf8')
    const match = /Content-Length:\s*(\d+)/i.exec(header)
    if (!match) {
      buffer = buffer.subarray(headerEnd + 4)
      continue
    }
    const length = Number(match[1])
    const start = headerEnd + 4
    const end = start + length
    if (buffer.length < end) break
    const message = JSON.parse(buffer.subarray(start, end).toString('utf8'))
    buffer = buffer.subarray(end)
    handle(message)
  }
})
`
}

const FAKE_LSP_SERVER = buildFakeLspServer(String.raw`
const documents = new Map()

function offsetAt(text, position) {
  const lines = text.split('\n')
  let offset = 0
  for (let i = 0; i < position.line; i++) offset += lines[i].length + 1
  return offset + position.character
}

function diagnostics(uri) {
  const text = documents.get(uri) || ''
  send({
    jsonrpc: '2.0',
    method: 'textDocument/publishDiagnostics',
    params: {
      uri,
      diagnostics: text.includes('bad')
        ? [{
            range: { start: { line: 0, character: 3 }, end: { line: 0, character: 6 } },
            severity: 1,
            source: 'fake-lsp',
            message: 'bad symbol'
          }]
        : []
    }
  })
}

function handle(message) {
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        capabilities: {
          textDocumentSync: { openClose: true, change: 2 },
          completionProvider: { triggerCharacters: ['.'] },
          hoverProvider: true,
          definitionProvider: true
        }
      }
    })
    return
  }
  if (message.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: message.id, result: null })
    return
  }
  if (message.method === 'exit') {
    process.exit(0)
  }
  if (message.method === 'textDocument/didOpen') {
    const doc = message.params.textDocument
    documents.set(doc.uri, doc.text)
    diagnostics(doc.uri)
    return
  }
  if (message.method === 'textDocument/didChange') {
    const uri = message.params.textDocument.uri
    const change = message.params.contentChanges[0]
    const current = documents.get(uri) || ''
    documents.set(uri, change.range
      ? current.slice(0, offsetAt(current, change.range.start)) + change.text +
        current.slice(offsetAt(current, change.range.end))
      : change.text)
    diagnostics(uri)
    return
  }
  if (message.method === 'textDocument/didClose') {
    documents.delete(message.params.textDocument.uri)
    return
  }
  if (message.method === 'textDocument/completion') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { isIncomplete: false, items: [{ label: 'completionItem', kind: 3 }] }
    })
    return
  }
  if (message.method === 'textDocument/hover' && message.params.position.line === 99) {
    const text = documents.get(message.params.textDocument.uri)
    send({ jsonrpc: '2.0', id: message.id, result: { contents: { kind: 'plaintext', value: text } } })
    return
  }
  if (message.method === 'textDocument/hover') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { contents: { kind: 'markdown', value: '**hovered**' } }
    })
    return
  }
  if (message.method === 'textDocument/references') {
    const { textDocument, position, context } = message.params
    const locations = [{ uri: textDocument.uri,
      range: { start: position, end: { line: position.line, character: position.character + 6 } } }]
    if (context.includeDeclaration) locations.push({ uri: textDocument.uri,
      range: { start: { line: 0, character: 4 }, end: { line: 0, character: 10 } } })
    send({ jsonrpc: '2.0', id: message.id,
      result: documents.get(textDocument.uri)?.includes('expire') ? locations : null })
    return
  }
  if (message.method === 'textDocument/definition') {
    const uri = message.params.textDocument.uri
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        uri,
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } }
      }
    })
    return
  }
  if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, result: null })
  }
}
`)

const EXITING_LSP_SERVER = buildFakeLspServer(String.raw`
const fs = require('fs')
fs.writeFileSync(process.argv[2], String(process.pid))

function handle(message) {
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { capabilities: { textDocumentSync: { openClose: true, change: 1 } } }
    })
    return
  }
  if (message.method === 'textDocument/didOpen') {
    process.exit(42)
  }
}
`)

const UNC_DIAGNOSTIC_LSP_SERVER = buildFakeLspServer(String.raw`
function handle(message) {
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { capabilities: { textDocumentSync: { openClose: true, change: 1 } } }
    })
    return
  }
  if (message.method === 'textDocument/didOpen') {
    send({
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: {
        uri: 'file://server/share/repo/main.rs',
        diagnostics: [{
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
          message: 'unc diagnostic'
        }]
      }
    })
  }
}
`)

const CONFIG_REQUEST_LSP_SERVER = buildFakeLspServer(String.raw`
let documentUri = null

function handle(message) {
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { capabilities: { textDocumentSync: { openClose: true, change: 1 } } }
    })
    return
  }
  if (message.method === 'textDocument/didOpen') {
    documentUri = message.params.textDocument.uri
    send({
      jsonrpc: '2.0',
      id: 99,
      method: 'workspace/configuration',
      params: { items: [{ section: 'a' }, { section: 'b' }] }
    })
    return
  }
  if (message.id === 99) {
    send({
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: {
        uri: documentUri,
        diagnostics: [{
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
          message: 'config entries: ' + message.result.length
        }]
      }
    })
  }
}
`)

// Records every method so tests can prove which notifications reached the server.
const RECORDING_LSP_SERVER = (textDocumentSync: string, onChange = '') =>
  buildFakeLspServer(String.raw`
const fs = require('fs')

function handle(message) {
  fs.appendFileSync(process.argv[2], message.method + '\n')
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id,
      result: { capabilities: { textDocumentSync: ${textDocumentSync} } } })
    return
  }
  if (message.method === 'textDocument/didChange') {
    const uri = message.params.textDocument.uri
    ${onChange}
    return
  }
  if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, result: null })
  }
}
`)

const STUBBORN_LSP_SERVER = buildFakeLspServer(String.raw`
const fs = require('fs')
fs.writeFileSync(process.argv[2], String(process.pid))

function handle(message) {
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { capabilities: { textDocumentSync: { openClose: true, change: 1 } } }
    })
    return
  }
  if (message.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: message.id, result: null })
    return
  }
  if (message.method === 'exit') {
    return
  }
  if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, result: null })
  }
}

process.on('SIGTERM', () => {})
setInterval(() => {}, 1_000)
`)

async function waitForDiagnostics(
  events: { diagnostics: LspDiagnostic[] }[],
  count: number
): Promise<LspDiagnostic[]> {
  return vi.waitFor(
    () => {
      const last = events.at(-1)
      if (!last || last.diagnostics.length !== count) {
        throw new Error(`Timed out waiting for ${count} diagnostics`)
      }
      return last.diagnostics
    },
    { timeout: 2_000, interval: 20 }
  )
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('LspProcessSession', () => {
  let dir: string
  let session: LspProcessSession | null = null

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-lsp-session-'))
  })

  afterEach(async () => {
    await session?.dispose()
    session = null
    rmSync(dir, { recursive: true, force: true })
  })

  function startRecordingSession(
    source: string,
    onDiagnostics?: (event: { diagnostics: LspDiagnostic[] }) => void
  ): { filePath: string; logPath: string } {
    const serverPath = join(dir, 'recording-lsp.cjs')
    const logPath = join(dir, 'methods.log')
    writeFileSync(serverPath, source)
    session = new LspProcessSession({
      rootPath: dir,
      languageId: 'rust',
      server: { command: process.execPath, args: [serverPath, logPath] },
      onDiagnostics
    })
    return { filePath: join(dir, 'main.rs'), logPath }
  }

  it('applies incremental edits with UTF-16 ranges over multi-line text', async () => {
    const serverPath = join(dir, 'fake-lsp.cjs')
    const filePath = join(dir, 'main.rs')
    writeFileSync(serverPath, FAKE_LSP_SERVER)
    session = new LspProcessSession({
      rootPath: dir,
      languageId: 'rust',
      server: { command: process.execPath, args: [serverPath] }
    })

    await session.openDocument(filePath, 'rust', 'fn ok() {}\n// 🎉 first 🎉')
    await session.changeDocument(filePath, 'fn ok() {}\n// 🎉 second')

    const hover = await session.hover(filePath, { line: 99, character: 0 })
    expect(hover).toEqual({ contents: { kind: 'plaintext', value: 'fn ok() {}\n// 🎉 second' } })
  })

  it('skips open, change, and close notifications the server did not ask for', async () => {
    const { filePath, logPath } = startRecordingSession(
      RECORDING_LSP_SERVER('{ openClose: false, change: 0 }')
    )

    await session!.openDocument(filePath, 'rust', 'fn a() {}')
    await session!.changeDocument(filePath, 'fn b() {}')
    expect(session!.getOpenDocumentCount()).toBe(1)
    await session!.closeDocument(filePath)
    await session!.hover(filePath, { line: 0, character: 0 })

    expect(readFileSync(logPath, 'utf-8').trim().split('\n')).toEqual([
      'initialize',
      'initialized',
      'textDocument/hover'
    ])
  })

  it('drops diagnostics published for an older document version', async () => {
    const events: { diagnostics: LspDiagnostic[] }[] = []
    const { filePath } = startRecordingSession(
      RECORDING_LSP_SERVER(
        '{ openClose: true, change: 1 }',
        `send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, version: 1,
      diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        message: 'stale' }] } })`
      ),
      (event) => events.push(event)
    )

    await session!.openDocument(filePath, 'rust', 'fn a() {}')
    await session!.changeDocument(filePath, 'fn b() {}')
    await session!.hover(filePath, { line: 0, character: 0 })

    expect(events).toEqual([])
  })

  it('handles initialize, document sync, diagnostics, completion, hover, and definition', async () => {
    const serverPath = join(dir, 'fake-lsp.cjs')
    const filePath = join(dir, 'main.rs')
    const diagnostics: { diagnostics: LspDiagnostic[] }[] = []
    writeFileSync(serverPath, FAKE_LSP_SERVER)
    writeFileSync(filePath, 'fn bad() {}')

    session = new LspProcessSession({
      rootPath: dir,
      languageId: 'rust',
      server: { command: process.execPath, args: [serverPath] },
      onDiagnostics: (event) => diagnostics.push(event)
    })

    await session.openDocument(filePath, 'rust', 'fn bad() {}')
    expect(await waitForDiagnostics(diagnostics, 1)).toMatchObject([
      { message: 'bad symbol', source: 'fake-lsp' }
    ])

    const completion = await session.completion(filePath, { line: 0, character: 3 })
    expect(completion).toMatchObject({ items: [{ label: 'completionItem' }] })

    const hover = await session.hover(filePath, { line: 0, character: 3 })
    expect(hover).toEqual({ contents: { kind: 'markdown', value: '**hovered**' } })

    const definition = await session.definition(filePath, { line: 0, character: 3 })
    expect(definition).toHaveLength(1)
    expect(definition[0].range.start).toEqual({ line: 0, character: 0 })

    await session.changeDocument(filePath, 'fn ok() {}')
    expect(await waitForDiagnostics(diagnostics, 0)).toEqual([])

    await session.closeDocument(filePath)
    expect(session.getOpenDocumentCount()).toBe(0)
  })

  it('finds Kotlin references with UTF-16 positions and the requested declaration policy', async () => {
    const serverPath = join(dir, 'references.cjs')
    const filePath = join(dir, 'Seat.kt')
    writeFileSync(serverPath, FAKE_LSP_SERVER)
    session = new LspProcessSession({
      rootPath: dir,
      languageId: 'kotlin',
      server: { command: process.execPath, args: [serverPath] },
      onDiagnostics: () => {}
    })
    await session.openDocument(filePath, 'kotlin', 'fun expire() {}')
    const position = { line: 2, character: 7 }
    const usages = await session.references(filePath, position, false)
    expect(usages).toHaveLength(1)
    expect(usages[0].range.start).toEqual(position)
    expect(await session.references(filePath, position, true)).toHaveLength(2)
    expect(await session.references(filePath, position, false, 'fun renamed() {}')).toEqual([])
  })

  it('rejects later requests without writing to a crashed server pipe', async () => {
    const serverPath = join(dir, 'exiting-lsp.cjs')
    const pidPath = join(dir, 'exiting.pid')
    const filePath = join(dir, 'main.rs')
    writeFileSync(serverPath, EXITING_LSP_SERVER)

    const activeSession = new LspProcessSession({
      rootPath: dir,
      languageId: 'rust',
      server: { command: process.execPath, args: [serverPath, pidPath] }
    })
    session = activeSession

    await activeSession.openDocument(filePath, 'rust', 'fn main() {}')
    const pid = await vi.waitFor(
      () => {
        expect(existsSync(pidPath)).toBe(true)
        const value = Number(readFileSync(pidPath, 'utf-8').trim())
        expect(Number.isInteger(value) && value > 0).toBe(true)
        return value
      },
      { timeout: 2_000, interval: 20 }
    )
    await vi.waitFor(() => expect(processIsRunning(pid)).toBe(false), {
      timeout: 2_000,
      interval: 20
    })

    await vi.waitFor(
      async () => {
        await expect(activeSession.completion(filePath, { line: 0, character: 1 })).rejects.toThrow(
          'LSP session is not running'
        )
      },
      { timeout: 2_000, interval: 20 }
    )
  })

  it('preserves UNC hosts when converting diagnostic file URIs', async () => {
    const serverPath = join(dir, 'unc-lsp.cjs')
    const filePath = join(dir, 'main.rs')
    const diagnostics: { filePath: string; diagnostics: LspDiagnostic[] }[] = []
    writeFileSync(serverPath, UNC_DIAGNOSTIC_LSP_SERVER)

    session = new LspProcessSession({
      rootPath: dir,
      languageId: 'rust',
      server: { command: process.execPath, args: [serverPath] },
      onDiagnostics: (event) => diagnostics.push(event)
    })

    await session.openDocument(filePath, 'rust', 'fn main() {}')
    await waitForDiagnostics(diagnostics, 1)

    expect(diagnostics.at(-1)?.filePath).toBe('\\\\server\\share\\repo\\main.rs')
  })

  it('responds to workspace configuration requests with one entry per item', async () => {
    const serverPath = join(dir, 'config-lsp.cjs')
    const filePath = join(dir, 'main.rs')
    const diagnostics: { diagnostics: LspDiagnostic[] }[] = []
    writeFileSync(serverPath, CONFIG_REQUEST_LSP_SERVER)

    session = new LspProcessSession({
      rootPath: dir,
      languageId: 'rust',
      server: { command: process.execPath, args: [serverPath] },
      onDiagnostics: (event) => diagnostics.push(event)
    })

    await session.openDocument(filePath, 'rust', 'fn main() {}')

    expect(await waitForDiagnostics(diagnostics, 1)).toMatchObject([
      { message: 'config entries: 2' }
    ])
  })

  it('kills a language-server process that ignores exit during dispose', async () => {
    const serverPath = join(dir, 'stubborn-lsp.cjs')
    const pidPath = join(dir, 'stubborn.pid')
    const filePath = join(dir, 'main.rs')
    writeFileSync(serverPath, STUBBORN_LSP_SERVER)

    session = new LspProcessSession({
      rootPath: dir,
      languageId: 'rust',
      server: { command: process.execPath, args: [serverPath, pidPath] }
    })

    await session.openDocument(filePath, 'rust', 'fn main() {}')
    const pid = await vi.waitFor(
      () => {
        expect(existsSync(pidPath)).toBe(true)
        const value = Number(readFileSync(pidPath, 'utf-8').trim())
        expect(Number.isInteger(value) && value > 0).toBe(true)
        return value
      },
      { timeout: 2_000, interval: 20 }
    )

    await session.dispose()
    session = null

    await vi.waitFor(() => expect(processIsRunning(pid)).toBe(false), {
      timeout: 2_000,
      interval: 20
    })
  })
})
