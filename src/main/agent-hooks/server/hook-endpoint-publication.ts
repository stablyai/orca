import { join } from 'node:path'
import {
  getEndpointFileName,
  writeEndpointFile
} from '../../../shared/agent-hook-listener/transport/endpoint-publication'
import {
  ORCA_HOOK_PROTOCOL_VERSION,
  ORCA_HOOK_RAW_JSON_TRANSPORT
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'

/** The endpoint file terminals read to reach this hook server, and the environment naming it. */
export class HookEndpointPublication {
  private endpointDir: string | null = null
  private endpointFilePath: string | null = null
  private written = false

  constructor(
    private readonly host: {
      transport: () => { port: number; token: string; env: string }
      statusHooksEnabled: () => boolean
    }
  ) {}

  get dir(): string | null {
    return this.endpointDir
  }

  get filePath(): string | null {
    return this.endpointFilePath
  }

  /** Returns the endpoint directory. */
  configure(userDataPath: string, endpointNamespace?: string): string {
    // Dev endpoints are per instance; packaged endpoints stay stable for PTY reconnect.
    this.endpointDir = endpointNamespace
      ? join(userDataPath, 'agent-hooks', endpointNamespace)
      : join(userDataPath, 'agent-hooks')
    this.endpointFilePath = join(this.endpointDir, getEndpointFileName())
    return this.endpointDir
  }

  write(): void {
    if (!this.endpointDir || !this.endpointFilePath) {
      return
    }
    this.written = false
    const ok = writeEndpointFile(this.endpointDir, this.endpointFilePath, {
      ...this.host.transport(),
      version: ORCA_HOOK_PROTOCOL_VERSION,
      openCodeTui: true,
      transport: ORCA_HOOK_RAW_JSON_TRANSPORT
    })
    this.written = ok
  }

  /** Stops offering the file to new terminals; the file itself stays on disk. */
  withdraw(): void {
    this.written = false
  }

  reset(): void {
    this.endpointDir = null
    this.endpointFilePath = null
    this.written = false
  }

  buildPtyEnv(awaitingHookDecision = false): Record<string, string> {
    const { port, token, env: hookEnv } = this.host.transport()
    if ((!this.host.statusHooksEnabled() && !awaitingHookDecision) || port <= 0 || !token) {
      return {}
    }
    const env: Record<string, string> = {
      ORCA_AGENT_HOOK_PORT: String(port),
      ORCA_AGENT_HOOK_TOKEN: token,
      ORCA_AGENT_HOOK_ENV: hookEnv,
      ORCA_AGENT_HOOK_VERSION: ORCA_HOOK_PROTOCOL_VERSION,
      ORCA_AGENT_HOOK_OPENCODE_TUI: '1',
      ORCA_AGENT_HOOK_TRANSPORT: ORCA_HOOK_RAW_JSON_TRANSPORT
    }
    // Hooks read the endpoint on invocation; dev instances must not steal each other's hooks.
    if (this.written && this.endpointFilePath) {
      env.ORCA_AGENT_HOOK_ENDPOINT = this.endpointFilePath
    }
    return env
  }
}
