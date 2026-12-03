import {
  findInterpreterEntrypointToken,
  tokenizeCommandLine
} from '../../shared/agent-status/process/agent-command-line-entrypoint'
import {
  GENERIC_PROCESS_NAME_AGENTS,
  recognizeAgentProcess,
  recognizeAgentProcessFromCommandLine
} from '../../shared/agent-status/process/agent-process-recognition'
import type { TerminalAgent } from '../../shared/agent-status/identity/terminal-agent'
import { executableBasename } from './process-index'

const SHELLS = new Set(['bash', 'cmd', 'fish', 'powershell', 'pwsh', 'sh', 'wsl', 'zsh'])
const BUILD_TOOLS = new Set(['cargo', 'cmake', 'esbuild', 'make', 'msbuild', 'tsc', 'webpack'])
const TEST_RUNNERS = new Set(['jest', 'playwright', 'pytest', 'vitest'])
const DEV_SERVERS = new Set(['next', 'vite', 'webpack-dev-server'])

export type ProcessCommandRole = {
  name: string
  commandClass:
    | 'agent-cli'
    | 'shell'
    | 'node-script'
    | 'build-tool'
    | 'test-runner'
    | 'dev-server'
    | 'unknown'
  agent?: TerminalAgent
  helper?: 'console-host' | 'language-server'
}

export function classifyProcessCommand(
  name: string | undefined,
  argv?: string
): ProcessCommandRole {
  const executable = executableBasename(name)?.toLowerCase() ?? ''
  const direct = recognizeAgentProcess(executable)?.agent
  const agent = argv
    ? recognizeAgentProcessFromCommandLine(argv, { includeHeadlessOneShot: true })?.agent
    : direct && !GENERIC_PROCESS_NAME_AGENTS.has(direct)
      ? direct
      : undefined
  if (agent) {
    return { name: executable === 'node' ? 'node' : agent, commandClass: 'agent-cli', agent }
  }
  const entrypoint = argv && findInterpreterEntrypointToken(tokenizeCommandLine(argv), executable)
  const tool =
    executableBasename(entrypoint || executable)
      ?.toLowerCase()
      .replace(/\.(?:c|m)?js$/, '') ?? ''
  if (BUILD_TOOLS.has(tool)) {
    return { name: tool, commandClass: 'build-tool' }
  }
  if (TEST_RUNNERS.has(tool)) {
    return { name: tool, commandClass: 'test-runner' }
  }
  if (DEV_SERVERS.has(tool)) {
    return { name: tool, commandClass: 'dev-server' }
  }
  if (SHELLS.has(executable)) {
    return { name: executable, commandClass: 'shell' }
  }
  if (executable === 'node') {
    return { name: executable, commandClass: 'node-script' }
  }
  if (executable === 'conhost' || executable === 'openconsole') {
    return { name: executable, commandClass: 'unknown', helper: 'console-host' }
  }
  if (/^language_server_windows_(?:x64|arm64)$/.test(executable)) {
    return { name: executable, commandClass: 'unknown', helper: 'language-server' }
  }
  return { name: 'unknown', commandClass: 'unknown' }
}
