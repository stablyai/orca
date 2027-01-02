import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeClient } from '../runtime/client'
import { normalizeTypedName } from '#shared/text/typed-name-normalization'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { foldTypedName } from '../projects/project-selector'
import { isLocalEnvironmentSelector } from './local-environment-selector'

export type SshTargetSummary = {
  id: string
  label: string
  remotePlatform?: 'linux' | 'darwin' | 'win32'
  connected?: boolean
  connectionStatus?: string
}
/** Owner-registered endpoint fields the summary RPC deliberately withholds from paired clients. */
export type SshTargetRegistration = SshTargetSummary & {
  host: string
  port: number
  username: string
  source?: 'ssh-config' | 'manual'
}
export type EnvironmentSummary = { id: string; name: string }

// Characters cmd, PowerShell and Git Bash do not all read literally inside double quotes.
const WINDOWS_SHELL_SPECIFIC = /[$`"\u201C-\u201E%!&|<>^\\\r\n]/

export function formatSavedEnvironmentSelector({ id, name }: EnvironmentSummary): string {
  let selector = quoteCliCommandArgument(name)
  if (process.platform === 'win32' && selector !== name) {
    // The environment cannot tell which shell reads the hint, so print a form they all read alike.
    selector = WINDOWS_SHELL_SPECIFIC.test(name) ? id : `"${name}"`
  }
  // Desktop can save a server named local, which the CLI always routes to this machine.
  return `--environment ${isLocalEnvironmentSelector(name) ? id : selector}`
}

export const LOCAL_HOST_LIST_NAME = 'this machine'

type HostAlternatives = {
  sshTargets: readonly SshTargetSummary[]
  environments: readonly EnvironmentSummary[]
}

export function isExactHostName(
  host: SshTargetSummary | EnvironmentSummary,
  selector: string
): boolean {
  const name = 'label' in host ? host.label : host.name
  return host.id === selector || normalizeTypedName(name) === normalizeTypedName(selector)
}

export function findSshTargetByName(
  targets: readonly SshTargetSummary[],
  name: string
): SshTargetSummary | undefined {
  const byId = targets.find((target) => target.id === name)
  if (byId) {
    return byId
  }
  const byLabel = matchesByLabel(targets, name)
  return byLabel.length === 1 ? byLabel[0] : undefined
}

function matchesByLabel(targets: readonly SshTargetSummary[], name: string): SshTargetSummary[] {
  const wanted = normalizeTypedName(name)
  const exact = targets.filter((target) => normalizeTypedName(target.label) === wanted)
  if (exact.length > 0) {
    return exact
  }
  const folded = foldTypedName(name)
  return targets.filter((target) => foldTypedName(target.label) === folded)
}

export function ambiguousSshTargets(
  targets: readonly SshTargetSummary[],
  name: string
): SshTargetSummary[] {
  const byLabel = matchesByLabel(targets, name)
  return byLabel.length > 1 ? byLabel : []
}

export function findEnvironmentByName(
  environments: readonly EnvironmentSummary[],
  name: string
): EnvironmentSummary | undefined {
  const byId = environments.find((environment) => environment.id === name)
  if (byId) {
    return byId
  }
  const byName = matchesByEnvironmentName(environments, name)
  return byName.length === 1 ? byName[0] : undefined
}

function matchesByEnvironmentName(
  environments: readonly EnvironmentSummary[],
  name: string
): EnvironmentSummary[] {
  const wanted = normalizeTypedName(name)
  const exact = environments.filter(
    (environment) => normalizeTypedName(environment.name) === wanted
  )
  if (exact.length > 0) {
    return exact
  }
  const folded = foldTypedName(name)
  return environments.filter((environment) => foldTypedName(environment.name) === folded)
}

export function ambiguousEnvironments(
  environments: readonly EnvironmentSummary[],
  name: string
): EnvironmentSummary[] {
  const byName = matchesByEnvironmentName(environments, name)
  return byName.length > 1 ? byName : []
}

export function crossKindNextSteps(
  name: string,
  alternatives: HostAlternatives,
  requested: 'environment' | 'ssh'
): string[] {
  const steps: string[] = []
  const ssh = findSshTargetByName(alternatives.sshTargets, name)
  const environment = findEnvironmentByName(alternatives.environments, name)
  if (requested !== 'ssh' && ssh) {
    steps.push(
      `"${name}" is an SSH target on this Orca host, not a paired server. Use --host ssh:${ssh.id}.`
    )
  }
  if (requested !== 'environment' && environment) {
    steps.push(
      `"${name}" is a paired Orca server, not an SSH target. Use ${formatSavedEnvironmentSelector(environment)}.`
    )
  }
  return steps
}

export async function fetchSshTargetSummaries(
  client: RuntimeClient
): Promise<RpcResultByMethod['ssh.listTargetSummaries']> {
  return (await client.call('ssh.listTargetSummaries')).result
}

// Best-effort discovery avoids replacing selector errors with SSH enumeration failures.
export async function listSshTargets(client: RuntimeClient): Promise<SshTargetSummary[]> {
  return fetchSshTargetSummaries(client).then(
    ({ targets }) => targets,
    () => []
  )
}

// Why: only this machine's owner may see endpoints. Best-effort like `listSshTargets`: an older
// host without the method or a down runtime degrades to an empty map so the summary rows and
// the local row still print.
export async function listRegisteredSshTargetsById(
  client: RuntimeClient
): Promise<Map<string, SshTargetRegistration>> {
  try {
    const result = await client.call<{ targets: SshTargetRegistration[] }>(
      'ssh.listEditableTargets'
    )
    return new Map(result.result.targets.map((target) => [target.id, target]))
  } catch {
    return new Map()
  }
}

/** `user@host:port`, the endpoint form `host list` prints for a registered SSH target. */
export function formatSshTargetEndpoint(target: {
  host: string
  port: number
  username: string
}): string {
  return `${target.username ? `${target.username}@` : ''}${target.host}:${target.port}`
}

export async function resolveSshHostTargetId(
  client: RuntimeClient,
  targetId: string,
  readEnvironments: () => Promise<EnvironmentSummary[]>,
  flagSpelling = `--host ssh:${targetId}`,
  bareName = false
): Promise<string> {
  // Strict listing: an unreachable host must not read as "no such target".
  const { targets } = await fetchSshTargetSummaries(client)
  const matched = findSshTargetByName(targets, targetId)
  if (matched) {
    return matched.id
  }
  const { RuntimeClientError } = await import('../runtime/connection/types.js')
  const ambiguous = ambiguousSshTargets(targets, targetId)
  if (ambiguous.length > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous SSH target in ${flagSpelling}: ${ambiguous.length} targets share that label. Use the target id.`,
      {
        knownSshTargets: ambiguous,
        nextSteps: ambiguous.map((target) => `Use --host ssh:${target.id} for ${target.label}.`)
      }
    )
  }
  const environments = await readEnvironments()
  throw new RuntimeClientError(
    'invalid_argument',
    bareName
      ? `Unknown host in ${flagSpelling}: it is not this machine or a paired Orca server the command can use, and the connected Orca host has no SSH target named ${targetId}. Run \`orca host list\` to see every name.`
      : `Unknown SSH target in ${flagSpelling}: this Orca host has no SSH target named or with id ${targetId}.`,
    {
      knownSshTargets: targets,
      knownEnvironments: environments,
      nextSteps: [
        ...crossKindNextSteps(targetId, { sshTargets: targets, environments }, 'ssh'),
        ...(targets.length > 0
          ? [`Known SSH targets: ${targets.map((target) => target.label).join(', ')}.`]
          : ['This Orca host has no SSH targets registered.'])
      ]
    }
  )
}
