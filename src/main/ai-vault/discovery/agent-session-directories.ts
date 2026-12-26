import { homedir } from 'node:os'
import { basename, join, normalize } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../../shared/file-access/absolute-dir-override'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'

function comparablePath(path: string): string {
  return normalize(path || '/').replace(/[\\/]+$/, '')
}

// Accept Pi/OMP home, agent, or sessions paths.
export function normalizeAgentSessionsDir(
  rawValue: string,
  agentHomeDirName: '.pi' | '.omp',
  homeDir: string = homedir()
): string {
  const trimmed = rawValue.trim()
  if (!trimmed) {
    return join(homeDir, agentHomeDirName, 'agent', 'sessions')
  }
  const normalized = expandLeadingHomePath(trimmed, homeDir).replace(/[\\/]+$/, '')
  // Home itself is an agent dir, whatever its name; as a sessions root it would be walked whole.
  if (comparablePath(normalized) === comparablePath(homeDir)) {
    return join(homeDir, 'sessions')
  }
  const leaf = basename(normalized)
  if (leaf === 'sessions') {
    return normalized
  }
  if (leaf === 'agent') {
    return join(normalized, 'sessions')
  }
  if (leaf === agentHomeDirName) {
    return join(normalized, 'agent', 'sessions')
  }
  return normalized
}

export function piSessionHistorySessionsDir(): string {
  return normalizeAgentSessionsDir(
    process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.pi', 'agent', 'sessions'),
    '.pi'
  )
}

function defaultPrimeAgentSessionsDir(): string {
  return join(homedir(), '.prime', 'agent', 'sessions')
}

// Pi/Prime expand leading ~ themselves; other CLIs such as Grok treat it literally.
function absoluteConfiguredDir(rawValue: string): string | null {
  const expanded = rawValue === '~' ? homedir() : rawValue.replace(/^~(?=[\\/])/, homedir())
  const normalized = expanded.replace(/[\\/]+$/, '')
  return resolveAbsoluteDirOverride(normalized, '') || null
}

// Prime always appends sessions, even when the configured agent directory is named sessions.
export function normalizePrimeAgentSessionsDir(rawAgentDir: string): string {
  const agentDir = absoluteConfiguredDir(rawAgentDir.trim())
  return agentDir ? join(agentDir, 'sessions') : defaultPrimeAgentSessionsDir()
}

// Explicit session-root overrides outrank the agent directory and are used verbatim.
export function primeAgentSessionsDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const sessionDir =
    env.PRIME_AGENT_SESSION_DIR?.trim() || env.PRIME_AGENT_CODING_AGENT_SESSION_DIR?.trim()
  if (sessionDir) {
    return absoluteConfiguredDir(sessionDir) ?? defaultPrimeAgentSessionsDir()
  }
  const agentDir = env.PRIME_AGENT_CODING_AGENT_DIR?.trim()
  return agentDir ? normalizePrimeAgentSessionsDir(agentDir) : defaultPrimeAgentSessionsDir()
}
