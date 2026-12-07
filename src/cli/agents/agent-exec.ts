// `orca agent exec <agent> <binary> -- [args...]`: what an agent's PATH shim in an Orca terminal
// evals. It prints the POSIX shell lines that exec the agent with Orca's MCP servers, or nothing
// to run it as typed; the shim then execs the binary itself, so no failure here stops the agent.
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { launcherFreeEnv } from '../mcp/mcp-command-launch'

const USAGE = 'Usage: orca agent exec <agent> <binary> -- [args...]'
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
// A typed agent waits this long at most for Orca before it starts as typed.
const TIMEOUT_MS = 8_000

export type AgentExecArgs = { agent: string; binary: string; args: string[] }

export function parseAgentExecArgs(rawArgs: readonly string[]): AgentExecArgs | null {
  const [agent, binary, separator, ...args] = rawArgs
  return agent && binary && separator === '--' ? { agent, binary, args } : null
}

type Launch = { argv: string[]; env: Record<string, string> }

/** The lines the shim evals; null for anything it shouldn't run. */
export function agentExecShellScript(launch: Launch, binary: string): string | null {
  const envNames = Object.keys(launch.env)
  if (launch.argv[0] !== binary || envNames.some((name) => !ENV_NAME.test(name))) {
    return null
  }
  return [
    ...envNames.map((name) => `export ${name}=${quotePosixShell(launch.env[name]!)}`),
    `exec ${launch.argv.map(quotePosixShell).join(' ')}`,
    ''
  ].join('\n')
}

/** The shell's env, as it was before Orca's launcher ran this CLI. */
function shellEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(launcherFreeEnv(process.env)).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  )
}

export const AGENT_EXEC_HANDLERS: Record<string, CommandHandler> = {
  'agent exec': async ({ client, cwd, rawArgs }) => {
    const parsed = parseAgentExecArgs(rawArgs ?? [])
    if (!parsed) {
      throw new RuntimeClientError('invalid_argument', USAGE)
    }
    const terminal = process.env.ORCA_TERMINAL_HANDLE
    if (!terminal || process.platform === 'win32') {
      return
    }
    const { result } = await client.call<{ launch: Launch | null }>(
      'mcpServers.terminalExec',
      {
        agent: parsed.agent,
        executable: parsed.binary,
        args: parsed.args,
        cwd,
        env: shellEnv(),
        terminal
      },
      { timeoutMs: TIMEOUT_MS }
    )
    const script = result.launch ? agentExecShellScript(result.launch, parsed.binary) : null
    if (script) {
      process.stdout.write(script)
    }
  }
}
