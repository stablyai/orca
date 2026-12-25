import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { answerWithNoTools } from './mcp-no-tools-server'

export const STDIO_MAX_BUFFER_BYTES = 64 * 1024 * 1024

export function waitForShutdown(output?: NodeJS.WriteStream, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      process.stdin.off('end', done).off('close', done)
      process.off('SIGINT', done).off('SIGTERM', done)
      output?.off('close', done).off('error', onError)
      signal?.removeEventListener('abort', done)
    }
    const done = (): void => {
      cleanup()
      resolve()
    }
    const onError = (error: NodeJS.ErrnoException): void => {
      cleanup()
      if (error.code === 'EPIPE') {
        resolve()
      } else {
        reject(error)
      }
    }
    output?.once('close', done).once('error', onError)
    signal?.addEventListener('abort', done)
    process.stdin.once('end', done).once('close', done)
    process.once('SIGINT', done).once('SIGTERM', done)
  })
}

export async function serveNoTools(version: string): Promise<void> {
  const stdio = new StdioServerTransport(process.stdin, process.stdout, {
    maxBufferSize: STDIO_MAX_BUFFER_BYTES
  })
  answerWithNoTools(stdio, version)
  const shutdown = new AbortController()
  try {
    await Promise.all([waitForShutdown(process.stdout, shutdown.signal), stdio.start()])
  } finally {
    shutdown.abort()
    await stdio.close()
  }
}
