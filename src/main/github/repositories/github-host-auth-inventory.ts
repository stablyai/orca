import {
  ghExecFileAsync,
  type GhExecOptions
} from '../../git/command-runner/hosted-cli/gh-exec-file'
import { parseAuthStatus } from '../accounts/auth-diagnose'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'

// GitHub operation slot holders await this probe, so it needs its own limiter.
const inventoryLimiter = new PrioritySemaphore(4)

type NormalizedGitHubHost = {
  hostname: string
  port: string | null
  authority: string
}

type GitHubHostAuthInventory = { hosts: NormalizedGitHubHost[]; complete: boolean }

export function normalizeGitHubHost(host: string): NormalizedGitHubHost | null {
  const match = host
    .trim()
    .toLowerCase()
    .match(/^([a-z0-9][a-z0-9.-]*)(?::(\d+))?$/i)
  if (!match) {
    return null
  }
  const hostname = match[1]
  // URL parsing already stripped default ports; remaining ports identify the API endpoint.
  const port = match[2] ?? null
  return { hostname, port, authority: port ? `${hostname}:${port}` : hostname }
}

export async function readGitHubHostAuthInventory(
  options: GhExecOptions
): Promise<GitHubHostAuthInventory | undefined> {
  let output: string
  let complete = true
  const release = await inventoryLimiter.acquire(0)
  try {
    const { stdout, stderr } = await ghExecFileAsync(['auth', 'status'], options)
    output = `${stdout}\n${stderr}`
  } catch (error) {
    // Nonzero auth status can still confirm a host; message-only spawn failures cannot.
    complete = false
    if (!error || typeof error !== 'object') {
      return undefined
    }
    output = [
      'stdout' in error ? error.stdout : undefined,
      'stderr' in error ? error.stderr : undefined
    ]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .join('\n')
    if (!output) {
      return undefined
    }
  } finally {
    release()
  }
  const hosts = Array.from(
    new Map(
      parseAuthStatus(output)
        .map((account) => normalizeGitHubHost(account.host))
        .filter((candidate): candidate is NormalizedGitHubHost => candidate !== null)
        .map((candidate) => [candidate.authority, candidate])
    ).values()
  )
  const signedOut =
    hosts.length === 0 && /^You are not logged into any GitHub hosts\./m.test(output)
  return { hosts, complete: complete || signedOut }
}

export function authenticatedHostFromInventory(
  host: string,
  inventory: readonly NormalizedGitHubHost[]
): string | null {
  const requested = normalizeGitHubHost(host)
  if (!requested) {
    return null
  }
  const exact = inventory.find((candidate) => candidate.authority === requested.authority)
  if (exact) {
    return exact.authority
  }
  if (requested.port) {
    return null
  }
  const compatible = inventory.filter((candidate) => candidate.hostname === requested.hostname)
  // SSH omits the API port; infer one only from an unambiguous authenticated endpoint.
  return compatible.length === 1 ? compatible[0].authority : null
}
