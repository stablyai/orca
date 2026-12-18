import { javaPathKey } from '../../shared/java-path'
import type { javaLaunch } from './runtime'
import { spawnNativeProcess } from '@orca/process-host/native-process-spawn'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { basename } from 'node:path'
import {
  type MessageConnection,
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  CancellationTokenSource
} from 'vscode-jsonrpc/node'
import type {
  CompletionItem,
  CompletionList,
  Diagnostic,
  Hover,
  SignatureHelp,
  CodeAction
} from 'vscode-languageserver-types'
import type { JavaEvent, JavaRequest, JavaResult } from '../../shared/java-lsp'

export class JavaSession {
  private readonly rpc: MessageConnection
  private readonly process: ReturnType<typeof spawnNativeProcess>
  private readonly ready: Promise<void>
  private readonly docs = new Map<
    string,
    { buffer: string; text: string; version: number; revision: number; diagnostics: Diagnostic[] }
  >()
  private serial = 0
  private stopped = false
  private readonly closed: Promise<void>
  constructor(
    root: string,
    launch: Awaited<ReturnType<typeof javaLaunch>>,
    private readonly emit: (event: JavaEvent) => void,
    ended: () => void
  ) {
    const { executable, args } = launch
    const env = { ...process.env }
    if (
      process.platform === 'linux' &&
      !/utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '')
    ) {
      delete env.LC_ALL
      env.LC_CTYPE = 'C.UTF-8'
    }
    const child = spawnNativeProcess(executable, args, {
      cwd: root,
      stdio: 'pipe',
      windowsHide: true,
      env
    })
    if (!child.stdin || !child.stdout || !child.stderr) {
      child.kill()
      throw new Error('Java language server requires piped stdio')
    }
    this.process = child
    child.stderr.resume()
    const rpc = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin)
    )
    this.rpc = rpc
    this.closed = new Promise<void>((resolve) =>
      child.once('close', () => {
        this.stopped = true
        rpc.dispose()
        ended()
        resolve()
      })
    )
    child.on('error', () => rpc.dispose())
    rpc.onRequest('client/registerCapability', () => null)
    rpc.onRequest('client/unregisterCapability', () => null)
    rpc.onRequest('window/workDoneProgress/create', () => null)
    const folder = { uri: pathToFileURL(root).href, name: basename(root) }
    rpc.onRequest('workspace/workspaceFolders', () => [folder])
    rpc.onNotification(
      'textDocument/publishDiagnostics',
      (params: { uri: string; version?: number; diagnostics: Diagnostic[] }) => {
        if (!params.uri.startsWith('file:')) {
          return
        }
        const file = fileURLToPath(params.uri)
        const doc = this.docs.get(javaPathKey(file))
        if (!doc || (params.version != null && params.version !== doc.version)) {
          return
        }
        doc.diagnostics = params.diagnostics
        this.emit({
          file,
          buffer: doc.buffer,
          version: doc.revision,
          diagnostics: doc.diagnostics
        })
      }
    )
    rpc.listen()
    this.ready = this.ask(
      'initialize',
      {
        processId: process.pid,
        rootUri: folder.uri,
        workspaceFolders: [folder],
        capabilities: {
          workspace: { workspaceFolders: true },
          textDocument: {
            completion: { completionItem: { snippetSupport: true } },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            codeAction: {
              codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix'] } }
            },
            publishDiagnostics: { versionSupport: true }
          }
        },
        initializationOptions: {
          settings: {
            java: {
              configuration: { updateBuildConfiguration: 'automatic' },
              import: { maven: { enabled: true }, gradle: { enabled: true } },
              completion: { enabled: true },
              signatureHelp: { enabled: true }
            }
          }
        }
      },
      90000
    ).then(() => rpc.sendNotification('initialized', {}))
    void this.ready.catch(() => this.stop())
  }
  private async ask<T>(method: string, params: object, ms = 10000): Promise<T> {
    const source = new CancellationTokenSource()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.rpc.sendRequest<T>(method, params, source.token),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            source.cancel()
            reject(new Error(`Java request timed out: ${method}`))
          }, ms)
        })
      ])
    } finally {
      clearTimeout(timer)
      source.dispose()
    }
  }
  async run(req: Extract<JavaRequest, { file: string }>): Promise<JavaResult> {
    await this.ready
    const uri = pathToFileURL(req.file).href
    const key = javaPathKey(req.file)
    const textDocument = { uri }
    const old = this.docs.get(key)
    // JDT LS accepts one live text snapshot per URI. Never overwrite a different model.
    if (old && old.buffer !== req.buffer) {
      return { busy: true }
    }
    if (req.method === 'close') {
      if (old) {
        this.docs.delete(key)
        await this.rpc.sendNotification('textDocument/didClose', { textDocument })
        this.emit({ released: req.file })
      }
      return {}
    }
    if (!old || old.text !== req.text) {
      const version = ++this.serial
      this.docs.set(key, {
        buffer: req.buffer,
        text: req.text,
        version,
        revision: req.version,
        diagnostics: []
      })
      await (!old
        ? this.rpc.sendNotification('textDocument/didOpen', {
            textDocument: { uri, languageId: 'java', version, text: req.text }
          })
        : this.rpc.sendNotification('textDocument/didChange', {
            textDocument: { uri, version },
            contentChanges: [{ text: req.text }]
          }))
    } else if (old.revision !== req.version) {
      old.revision = req.version
      this.emit({
        file: req.file,
        buffer: old.buffer,
        version: old.revision,
        diagnostics: old.diagnostics
      })
    }
    const params = { textDocument, position: req.position }
    switch (req.method) {
      case 'completion': {
        const result = await this.ask<CompletionList | CompletionItem[] | null>(
          'textDocument/completion',
          params
        )
        const items = Array.isArray(result) ? result : (result?.items ?? [])
        return {
          completions: items.slice(0, 500).map((item) => ({
            label: item.label,
            kind: item.kind,
            detail: item.detail,
            documentation: item.documentation,
            filterText: item.filterText,
            sortText: item.sortText,
            insertText: item.insertText,
            insertTextFormat: item.insertTextFormat,
            textEdit: item.textEdit,
            additionalTextEdits: item.additionalTextEdits
          }))
        }
      }
      case 'hover':
        return { hover: await this.ask<Hover>('textDocument/hover', params) }
      case 'signature':
        return { signature: await this.ask<SignatureHelp>('textDocument/signatureHelp', params) }
      case 'fixes': {
        const diagnostics =
          this.docs
            .get(key)
            ?.diagnostics.filter(
              (d) =>
                d.range.start.line <= req.position.line && d.range.end.line >= req.position.line
            ) ?? []
        if (!diagnostics.length) {
          return {}
        }
        const actions = await this.ask<CodeAction[] | null>('textDocument/codeAction', {
          textDocument,
          range: diagnostics[0].range,
          context: { diagnostics, only: ['quickfix'] }
        })
        return {
          fixes: (actions ?? []).flatMap(({ edit, title, command }) => {
            const target = Object.keys(edit?.changes ?? {})[0]
            const edits =
              target?.startsWith('file:') && javaPathKey(fileURLToPath(target)) === key
                ? edit?.changes?.[target]
                : undefined
            return edits &&
              !command &&
              edit?.changes &&
              Object.keys(edit.changes).length === 1 &&
              !edit.documentChanges
              ? [{ title, edits }]
              : []
          })
        }
      }
      case 'sync':
        return {}
    }
  }
  stop(): Promise<void> {
    if (this.stopped) {
      return this.closed
    }
    this.stopped = true
    this.process.kill()
    const timer = setTimeout(() => this.process.kill('SIGKILL'), 3000)
    this.process.once('close', () => clearTimeout(timer))
    return this.closed
  }
}
