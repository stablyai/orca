import { join } from 'node:path'
import {
  ORCA_HOOK_PROTOCOL_VERSION,
  ORCA_HOOK_RAW_JSON_TRANSPORT
} from '#shared/agent-hook-listener/configuration/agent-hook-types'
import {
  getEndpointFileName,
  writeEndpointFile
} from '#shared/agent-hook-listener/transport/endpoint-publication'
import { PROMPT_CONTEXT_ENV } from '../claude/claude-typing-device-context'

/** How agents in this host's terminals reach the hook server: their environment, and the endpoint file it names. */
export class HookServerRuntimeEnv {
  private dir: string | null = null
  private filePath: string | null = null
  private written = false

  constructor(
    private readonly host: {
      transport: () => { port: number; token: string; env: string }
      statusHooksEnabled: () => boolean
      promptContextOn: () => boolean
    }
  ) {}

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
    if (this.host.promptContextOn()) {
      env[PROMPT_CONTEXT_ENV] = '1'
    }
    // Hooks read the endpoint on invocation; dev instances must not steal each other's hooks.
    if (this.written && this.filePath) {
      env.ORCA_AGENT_HOOK_ENDPOINT = this.filePath
    }
    return env
  }

  get endpointDir(): string | null {
    return this.dir
  }

  get endpointFilePath(): string | null {
    return this.filePath
  }

  writeEndpointFile(): void {
    if (!this.dir || !this.filePath) {
      return
    }
    this.written = false
    const ok = writeEndpointFile(this.dir, this.filePath, {
      ...this.host.transport(),
      version: ORCA_HOOK_PROTOCOL_VERSION,
      openCodeTui: true,
      transport: ORCA_HOOK_RAW_JSON_TRANSPORT
    })
    this.written = ok
  }

  /** Returns the endpoint directory. */
  configureEndpointPaths(userDataPath: string, endpointNamespace?: string): string {
    // Dev endpoints are per instance; packaged endpoints stay stable for PTY reconnect.
    this.dir = endpointNamespace
      ? join(userDataPath, 'agent-hooks', endpointNamespace)
      : join(userDataPath, 'agent-hooks')
    this.filePath = join(this.dir, getEndpointFileName())
    return this.dir
  }

  /** Stops offering the file to new terminals; the file itself stays on disk. */
  withdrawEndpointFile(): void {
    this.written = false
  }

  reset(): void {
    this.dir = null
    this.filePath = null
    this.written = false
  }
}
