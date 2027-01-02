import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { parseHostFlag } from './execution-host-flag'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import {
  fetchSshTargetSummaries,
  LOCAL_HOST_LIST_NAME,
  resolveSshHostTargetId,
  type SshTargetSummary
} from './host-selector-alternatives'
import { normalizeTypedName } from '../../shared/text/typed-name-normalization'
import { getDefaultUserDataPath } from '../runtime/profile/metadata'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'

// SSH targets are saved and connected by the desktop app's runtime, through the same RPCs Settings uses.
export const SSH_TARGET_HANDLERS: Record<string, CommandHandler> = {
  'host add': async ({ client, flags, json }) => {
    rejectThisRuntimeRetargeting(
      flags,
      '`orca host add`. It saves an SSH target in this machine\u2019s own Orca runtime, the same one `orca host list` reads.',
      'Run `orca host add` on that machine to save an SSH target there.'
    )
    const target = readSshTargetInput(flags)
    // Strict listing: an unreachable runtime must fail here, not after a half-checked add.
    const { targets } = await fetchSshTargetSummaries<SshTargetSummary>(client)
    const taken = targets.find(
      (candidate) => normalizeTypedName(candidate.label) === normalizeTypedName(target.label)
    )
    if (taken) {
      throw new RuntimeClientError(
        'invalid_argument',
        `An SSH target named ${taken.label} already exists (ssh:${taken.id}).`,
        {
          nextSteps: [
            `Connect it with \`orca host connect --host ssh:${taken.id}\`.`,
            'Pass --name to save another target under a different name.'
          ]
        }
      )
    }
    // Same RPC as Settings; configHost=host lets ssh resolve an ~/.ssh/config alias.
    const response = await client.call<{ target: { id: string; label: string } }>('ssh.addTarget', {
      target
    })
    const added = describeSshTarget(response.result.target)
    if (flags.get('connect') !== true) {
      printResult(
        { ...response, result: { added } },
        json,
        (result: { added: SshTargetRow }) =>
          `Added SSH target ${result.added.name} (ssh:${result.added.id}).`
      )
      return
    }
    let connected: RuntimeRpcSuccess<{ state: SshPublicState }>
    try {
      connected = await connectSshTarget(client, added.id)
    } catch (error) {
      throw new RuntimeClientError(
        error instanceof RuntimeClientError ? error.code : 'runtime_error',
        `Added SSH target ${added.name} (ssh:${added.id}), but connecting failed: ${error instanceof Error ? error.message : String(error)}`,
        { added, nextSteps: [`Retry with \`orca host connect --host ssh:${added.id}\`.`] }
      )
    }
    printResult(
      { ...connected, result: { added, state: connected.result.state } },
      json,
      (result: { added: SshTargetRow; state: SshPublicState }) =>
        `Added SSH target ${result.added.name} (ssh:${result.added.id}); ${formatSshState(result.state)}.`
    )
  },
  'host connect': async ({ client, flags, json }) => {
    rejectThisRuntimeRetargeting(
      flags,
      '`orca host connect`. It connects an SSH target saved in this machine\u2019s own Orca runtime, the same one `orca host list` reads.',
      'Run `orca host connect` on that machine to connect an SSH target saved there.'
    )
    const selector = requireConnectableSshHostFlag(flags)
    const targetId = await resolveSshHostTargetId(
      client,
      selector.value,
      async () => listEnvironments(getDefaultUserDataPath()),
      selector.spelling,
      selector.bareName
    )
    const { targets } = await fetchSshTargetSummaries<SshTargetSummary>(client)
    const summary = targets.find((candidate) => candidate.id === targetId)
    const target = describeSshTarget(summary ?? { id: targetId, label: targetId })
    const connected = await connectSshTarget(client, target.id)
    printResult(
      { ...connected, result: { target, state: connected.result.state } },
      json,
      (result: { target: SshTargetRow; state: SshPublicState }) =>
        `SSH target ${result.target.name} (ssh:${result.target.id}): ${formatSshState(result.state)}.`
    )
  }
}

// Targets live in this machine's runtime; reject flags that imply a different one.
function rejectThisRuntimeRetargeting(
  flags: Map<string, string | boolean>,
  suffix: string,
  crossHostNextStep: string
): void {
  rejectRemoteSelectionFlags(flags, suffix, {
    nextSteps: [crossHostNextStep, 'Drop the flag to answer for this machine.']
  })
}

type SshTargetRow = { kind: 'ssh'; name: string; id: string; selector: string }
type SshPublicState = { status?: string } | null

// First connect deploys the Orca relay over SSH, which can outlast the default request timeout.
const SSH_CONNECT_TIMEOUT_MS = 120_000

function describeSshTarget(target: { id: string; label: string }): SshTargetRow {
  return { kind: 'ssh', name: target.label, id: target.id, selector: `--host ssh:${target.id}` }
}

function connectSshTarget(
  client: RuntimeClient,
  targetId: string
): Promise<RuntimeRpcSuccess<{ state: SshPublicState }>> {
  return client.call<{ state: SshPublicState }>(
    'ssh.connect',
    { targetId },
    { timeoutMs: SSH_CONNECT_TIMEOUT_MS }
  )
}

function formatSshState(state: SshPublicState): string {
  return state?.status === 'connected' ? 'connected' : `status ${state?.status ?? 'unknown'}`
}

/** Mirrors the Settings form: configHost defaults to host, and the label to [user@]host[:port]. */
function readSshTargetInput(flags: Map<string, string | boolean>): {
  label: string
  host: string
  configHost: string
  port: number
  username: string
  allowRemoteCliControl: boolean
} {
  const host = getRequiredStringFlag(flags, 'host').trim()
  if (!host) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --host')
  }
  const named = normalizeTypedName(host)
  if (
    host.startsWith('ssh:') ||
    host.startsWith('runtime:') ||
    named === 'local' ||
    named === LOCAL_HOST_LIST_NAME
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      `\`orca host add\` takes an ssh destination for --host, and ${host} is an Orca host selector.`,
      {
        nextSteps: [
          'Pass a hostname, IP address, or ~/.ssh/config Host alias, such as --host build-box.',
          'Connect a target that is already saved with `orca host connect --host ssh:<target-id>`.'
        ]
      }
    )
  }
  if (/\s/.test(host) || host.includes('@')) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid --host value: ${host}. Pass only the hostname or ~/.ssh/config alias.`,
      { nextSteps: ['Pass the user with --user and the port with --port.'] }
    )
  }
  const username = getOptionalStringFlag(flags, 'user')?.trim() ?? ''
  const port = getOptionalPositiveIntegerFlag(flags, 'port') ?? 22
  if (port > 65_535) {
    throw new RuntimeClientError('invalid_argument', 'Invalid --port: must be between 1 and 65535.')
  }
  const endpoint = port === 22 ? host : `${host.includes(':') ? `[${host}]` : host}:${port}`
  const label =
    getOptionalStringFlag(flags, 'name')?.trim() ||
    (username ? `${username}@${endpoint}` : endpoint)
  // Send true like Settings does: older runtimes read an omitted flag as disabled.
  return { label, host, configHost: host, port, username, allowRemoteCliControl: true }
}

function requireConnectableSshHostFlag(flags: Map<string, string | boolean>): {
  value: string
  spelling: string
  bareName: boolean
} {
  const host = parseHostFlag(flags)
  if (host?.kind === 'ssh') {
    return { value: host.targetId, spelling: `--host ssh:${host.targetId}`, bareName: false }
  }
  if (!host) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --host ssh:<target-id>')
  }
  if (host.kind === 'alias' && normalizeTypedName(host.alias) !== LOCAL_HOST_LIST_NAME) {
    return { value: host.alias, spelling: `--host ${host.alias}`, bareName: true }
  }
  const named = host.kind === 'alias' ? host.alias : host.id
  const nextStep =
    host.kind === 'runtime'
      ? 'A paired Orca server is reached with --environment <name>; it needs no SSH connection.'
      : 'This machine is always available and needs no SSH connection.'
  throw new RuntimeClientError(
    'invalid_argument',
    `\`orca host connect\` connects saved SSH targets only, and --host ${named} is not one.`,
    { nextSteps: [nextStep, 'Run `orca host list` to see each SSH target and its --host flag.'] }
  )
}
