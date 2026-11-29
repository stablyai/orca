import { connect as connectSocket } from 'node:net'
import type { McpServerConnection } from '../../shared/mcp-servers/mcp-servers'
import { RuntimeRpcFailureError } from '../runtime/connection/types'

const ATTEST_TIMEOUT_MS = 3_000
const MAX_ATTEST_TOKEN_CHARS = 256

export type McpConnectRpcCaller = {
  call(
    method: 'mcpServers.attest',
    params: Record<string, never>
  ): Promise<{ result: { port: number; challenge: string } }>
  call(
    method: 'mcpServers.connect',
    params: Record<string, unknown>
  ): Promise<{ result: McpServerConnection }>
}

/** Older Orca hosts validate `mcpServers.connect` strictly and reject `callerAttestation` with `invalid_argument`. */
export function isUnsupportedCallerAttestationRpcError(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcFailureError &&
    (error.code === 'invalid_argument' || error.code === 'invalid_params') &&
    error.message.includes('callerAttestation')
  )
}

export function isUnsupportedMcpAttestRpcError(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcFailureError &&
    (error.code === 'method_not_found' ||
      error.code === 'invalid_argument' ||
      error.code === 'invalid_params')
  )
}

function exchangeChallengeOverLoopback(port: number, challenge: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = connectSocket({ host: '127.0.0.1', port })
    let settled = false
    let buffer = ''
    const fail = (error: unknown) => {
      if (!settled) {
        settled = true
        socket.destroy()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
    socket.setEncoding('utf8')
    socket.setTimeout(ATTEST_TIMEOUT_MS, () =>
      fail(new Error('Timed out waiting for caller attestation token'))
    )
    socket.on('error', fail)
    socket.on('connect', () => {
      socket.write(`${challenge}\n`)
    })
    socket.on('data', (chunk: string) => {
      buffer += chunk
      if (buffer.length > MAX_ATTEST_TOKEN_CHARS) {
        fail(new Error('Caller attestation response exceeded maximum length'))
        return
      }
      const newline = buffer.indexOf('\n')
      if (newline === -1) {
        return
      }
      const token = buffer.slice(0, newline).trim()
      settled = true
      socket.end()
      if (!token) {
        reject(new Error('Empty caller attestation token'))
        return
      }
      resolve(token)
    })
    socket.on('end', () => {
      if (!settled) {
        fail(new Error('Caller attestation socket closed before returning a token'))
      }
    })
    socket.on('close', () => {
      if (!settled) {
        fail(new Error('Caller attestation socket closed before returning a token'))
      }
    })
  })
}

export async function attestMcpCaller(
  client: Pick<McpConnectRpcCaller, 'call'>,
  exchangeChallenge: (
    port: number,
    challenge: string
  ) => Promise<string> = exchangeChallengeOverLoopback
): Promise<string | undefined> {
  let issued: { port: number; challenge: string }
  try {
    const reply = await client.call('mcpServers.attest', {})
    issued = reply.result
  } catch (error) {
    if (isUnsupportedMcpAttestRpcError(error)) {
      return undefined
    }
    throw error
  }
  try {
    return await exchangeChallenge(issued.port, issued.challenge)
  } catch {
    // Let the host decide whether an unattested caller is allowed (e.g. hosts without bot records).
    return undefined
  }
}

export async function callMcpConnectWithAttestation(
  client: McpConnectRpcCaller,
  baseParams: {
    id: string
    agent: string
    workspaceId: string | null
    cwd: string
    botToken?: string
    callerSessionId?: string
  },
  needsAttestation: boolean,
  options: {
    attest?: (client: Pick<McpConnectRpcCaller, 'call'>) => Promise<string | undefined>
  } = {}
): Promise<{ result: McpServerConnection }> {
  const callerAttestation = needsAttestation
    ? await (options.attest ?? attestMcpCaller)(client)
    : undefined
  return client
    .call('mcpServers.connect', {
      ...baseParams,
      ...(callerAttestation !== undefined ? { callerAttestation } : {})
    })
    .catch(async (error: unknown) => {
      if (callerAttestation !== undefined && isUnsupportedCallerAttestationRpcError(error)) {
        return client.call('mcpServers.connect', baseParams)
      }
      throw error
    })
}
