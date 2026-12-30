import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  findTransport,
  getRuntimeMetadataPath,
  type RuntimeMetadata
} from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import { decodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import {
  pairedRuntimeConnectionFromOffer,
  type PairedRuntimeConnection
} from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-socket'
import { readRuntimeRpcStagedReply } from '#shared/remote-runtime/requests/runtime-rpc-staged-reply-read'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY,
  type RuntimeRpcStagedReplyPart
} from '#shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import {
  defaultConnectionConfigPath,
  loadSavedConnection,
  toPairedRuntimeConnection
} from './connection-store'

const BASE_CLIENT_CAPABILITIES = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  CLI_AGENT_CALLER_CLIENT_CAPABILITY,
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
] as const

const AGENT_SESSION_CLIENT_CAPABILITIES = [
  ...BASE_CLIENT_CAPABILITIES,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY
] as const

function capabilitiesFor(method: string): readonly string[] {
  return method === 'agent.read' || method === 'agent.send' || method === 'agent.wait'
    ? AGENT_SESSION_CLIENT_CAPABILITIES
    : BASE_CLIENT_CAPABILITIES
}

export class OrcaRpcClientError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'OrcaRpcClientError'
  }
}

export type OrcaClientMode =
  | { kind: 'remote'; connection: PairedRuntimeConnection }
  | { kind: 'local'; userDataPath: string }

function defaultOrcaUserDataPath(): string {
  const envPath = process.env.ORCA_USER_DATA_PATH?.trim()
  if (envPath) {
    return envPath
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'orca')
  }
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
  }
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'orca')
}

export function resolveOrcaClientMode(options: {
  local?: boolean
  configPath?: string
  pairingCode?: string
}): OrcaClientMode {
  if (options.local || process.env.ORCA_MCP_LOCAL === '1') {
    return { kind: 'local', userDataPath: defaultOrcaUserDataPath() }
  }
  const inlineCode = options.pairingCode ?? process.env.ORCA_PAIRING_CODE?.trim()
  if (inlineCode) {
    const offer = decodePairingOffer(inlineCode)
    if (offer.scope === 'mobile') {
      throw new OrcaRpcClientError(
        'invalid_pairing_scope',
        'ORCA_PAIRING_CODE must be a runtime access link, not a mobile link.'
      )
    }
    return { kind: 'remote', connection: pairedRuntimeConnectionFromOffer(offer) }
  }
  const configPath = options.configPath ?? defaultConnectionConfigPath()
  const saved = loadSavedConnection(configPath)
  if (!saved) {
    throw new OrcaRpcClientError(
      'not_paired',
      `No paired Orca host configured at ${configPath}. Run \`orca-mcp pair --code <orca://pair?...>\` or pass --local for this machine.`
    )
  }
  return { kind: 'remote', connection: toPairedRuntimeConnection(saved) }
}

async function sendLocalSocketRpc<TResult>(
  userDataPath: string,
  method: string,
  params: unknown,
  timeoutMs: number,
  orchestrationRequestId?: string
): Promise<RuntimeRpcResponse<TResult>> {
  const metadataPath = getRuntimeMetadataPath(userDataPath)
  if (!existsSync(metadataPath)) {
    throw new OrcaRpcClientError(
      'runtime_unavailable',
      `Orca runtime metadata not found at ${metadataPath}. Is Orca running locally?`
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated RuntimeMetadata JSON written by Orca runtime.
  const metadata = JSON.parse(readFileSync(metadataPath, 'utf-8')) as RuntimeMetadata
  const transport = findTransport(metadata, 'unix', 'named-pipe')
  if (!transport || !metadata.authToken) {
    throw new OrcaRpcClientError(
      'runtime_unavailable',
      'Local Orca runtime socket transport or auth token is unavailable.'
    )
  }
  const id = randomUUID()
  const payload = JSON.stringify({
    id,
    method,
    ...(params !== undefined ? { params } : {}),
    ...(orchestrationRequestId ? { orchestrationRequestId } : {}),
    authToken: metadata.authToken
  })

  return new Promise((resolve, reject) => {
    const socket = createConnection(transport.endpoint)
    let buffer = ''
    let settled = false
    const done = (fn: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.destroy()
      fn()
    }
    const timer = setTimeout(() => {
      done(() => reject(new OrcaRpcClientError('timeout', `RPC ${method} timed out`)))
    }, timeoutMs)
    timer.unref?.()

    socket.on('connect', () => {
      socket.write(`${payload}\n`)
    })
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8')
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
        if (!line) {
          continue
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch (error) {
          done(() =>
            reject(
              new OrcaRpcClientError(
                'bad_response',
                `Invalid JSON response from local Orca runtime: ${error instanceof Error ? error.message : String(error)}`
              )
            )
          )
          return
        }
        if (typeof parsed !== 'object' || parsed === null) {
          continue
        }
        // Skip keepalive/heartbeat frames until the matching RPC response arrives.
        if (
          ('_keepalive' in parsed && parsed._keepalive === true) ||
          ('_heartbeat' in parsed && parsed._heartbeat === true)
        ) {
          continue
        }
        if (!('id' in parsed) || parsed.id === undefined || parsed.id === id) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: response envelope matches our RPC request id from Orca local runtime.
          done(() => resolve(parsed as RuntimeRpcResponse<TResult>))
          return
        }
      }
    })
    socket.on('error', (error) => {
      done(() =>
        reject(
          new OrcaRpcClientError(
            'runtime_unavailable',
            `Could not connect to local Orca runtime: ${error.message}`
          )
        )
      )
    })
  })
}

export class OrcaRpcClient {
  constructor(readonly mode: OrcaClientMode) {}

  async call<TResult = Record<string, unknown>>(
    method: string,
    params?: unknown,
    options: { timeoutMs?: number; signal?: AbortSignal; orchestrationRequestId?: string } = {}
  ): Promise<TResult> {
    const timeoutMs = options.timeoutMs ?? 30_000
    const envelope = options.orchestrationRequestId
      ? { orchestrationRequestId: options.orchestrationRequestId }
      : undefined
    let response: RuntimeRpcResponse<TResult>
    if (this.mode.kind === 'local') {
      response = await sendLocalSocketRpc<TResult>(
        this.mode.userDataPath,
        method,
        params,
        timeoutMs,
        options.orchestrationRequestId
      )
    } else {
      const connection = this.mode.connection
      const raw = await sendRemoteRuntimeRequestOnSocket<TResult>(
        connection,
        method,
        params,
        timeoutMs,
        envelope,
        undefined,
        options.signal,
        capabilitiesFor(method)
      )
      response = await readRuntimeRpcStagedReply(raw, (stagedParams) =>
        sendRemoteRuntimeRequestOnSocket<RuntimeRpcStagedReplyPart>(
          connection,
          RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
          stagedParams,
          timeoutMs,
          undefined,
          undefined,
          options.signal,
          capabilitiesFor(RUNTIME_RPC_READ_STAGED_REPLY_METHOD)
        )
      )
    }
    if (!response.ok) {
      const code = response.error?.code ?? 'rpc_error'
      const message = response.error?.message ?? `Orca RPC ${method} failed`
      throw new OrcaRpcClientError(code, message)
    }
    return response.result
  }
}
