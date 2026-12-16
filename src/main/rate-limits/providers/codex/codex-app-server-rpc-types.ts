import type { CodexProbeContact } from './codex-rpc-failure-kind'
export type RpcResponse = {
  id: number
  result?: unknown
  error?: { code: number; message: string }
}
export type RpcDataStream = {
  on(event: 'data', listener: (chunk: Buffer) => void): unknown
  off(event: 'data', listener: (chunk: Buffer) => void): unknown
}
export type RpcInputStream = {
  write(data: string): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
}
export type CodexRpcCloseListener = (code: number | null, signal: NodeJS.Signals | null) => void

export type CodexRpcRateLimitChild = {
  stdin: RpcInputStream
  stdout: RpcDataStream
  stderr: RpcDataStream
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: CodexRpcCloseListener): unknown
  once(event: 'close', listener: CodexRpcCloseListener): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'close', listener: CodexRpcCloseListener): unknown
}

export type CodexAppServerBaseOptions = {
  child: CodexRpcRateLimitChild
  codexCommand: string
  initTimeoutMs: number
  rpcTimeoutMs: number
  signal?: AbortSignal
  onSpawnError?: (error: Error) => void
  terminate: () => Promise<void>
  onContact?: (contact: CodexProbeContact) => void
  beforeDispatch?: () => void
}

export type CodexAppServerRpcResult =
  | { kind: 'ok'; result: unknown }
  | { kind: 'rpc-error'; code: number; message: string; stderr: string }
  | { kind: 'spawn-error'; error: Error; stderr: string }
  | { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null; stderr: string }
  | { kind: 'timeout'; stderr: string }
  | { kind: 'aborted' }
