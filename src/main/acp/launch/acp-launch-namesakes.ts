// Other tools install a program by an agent's stock name; this tells them apart and passes over them.

import { realpath, stat } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { withCliRuntimeOnPathAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  isAntigravityIdeLauncher,
  mayBeAntigravityIde,
  normalizePathEntry,
  splitPath
} from '#shared/shell/command-resolution/node-cli-command-resolution'
import {
  readAgentCliVersion,
  type AgentCliVersionInput
} from '../../agent-launch/preflight/agent-cli-version-probe'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import type { StructuredAgentCommand } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { onAgentsRefreshedOnHost } from '../../preflight/agents-refreshed-on-host'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { structuredAgentEnvironmentIdentity } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import type { AcpLaunchSpec } from './acp-launch-contract'

// The newest answers; a launch environment that differs every time must not grow this without end.
const VERSION_REFUSALS_KEPT = 32
const versionRefusals = new Map<string, Promise<boolean>>()
// What a file runs on (the Node beside it, say) is in no key, so a refresh asks every file again.
onAgentsRefreshedOnHost(() => versionRefusals.clear())

/** Whether the file at `program` exits non-zero on `--version`; run once per file and environment, its answer shared by later and concurrent asks. */
async function refusesVersion(input: Omit<AgentCliVersionInput, 'operation'>): Promise<boolean> {
  const file = await stat(input.program, { bigint: true }).catch(() => null)
  if (!file) {
    return false
  }
  // Why the environment: it decides what the program finds (PATH) and how its runtime starts (NODE_OPTIONS).
  const key = JSON.stringify([
    input.program,
    // Inode and change time included: a replacement can keep its size and modification time.
    fileStatSignature(file),
    input.cwd,
    input.prefixArgs ?? [],
    structuredAgentEnvironmentIdentity(input.env ?? process.env)
  ])
  let refused = versionRefusals.get(key)
  // A hit moves to the newest end, so what is asked often is not the first dropped.
  versionRefusals.delete(key)
  if (!refused) {
    // Every outcome is kept: a timeout says nothing against the file, and asking again would cost each read its wait.
    refused = readAgentCliVersion(input).then(
      (seen) => seen.refused === true,
      () => false
    )
  }
  versionRefusals.set(key, refused)
  if (versionRefusals.size > VERSION_REFUSALS_KEPT) {
    versionRefusals.delete(versionRefusals.keys().next().value ?? key)
  }
  return refused
}

// Why not the bare name: spawning it searches PATH again and runs the namesake.
const onlyNamesakes = (command: string): AgentSessionPreSpawnError =>
  new AgentSessionPreSpawnError(`every ${command} found is another program by that name`, {
    reason: 'cliMissing'
  })

/** Refuses a bare name whose spawn would open the Antigravity IDE that the lookup passed over. */
export async function assertNotAntigravityIde(command: string, pathEnv: string): Promise<void> {
  if (!mayBeAntigravityIde(process.platform, command)) {
    return
  }
  for (const dir of splitPath(pathEnv, process.platform)) {
    const target = await realpath(join(dir, command)).catch(() => null)
    if (target && isAntigravityIdeLauncher(target)) {
      throw onlyNamesakes(command)
    }
  }
}

/** The first program by the stock name that is the agent: one exiting non-zero on `--version` is another tool by that name, passed over for the next. */
export async function resolvePastNamesakes(
  spec: AcpLaunchSpec,
  probe: { env: Readonly<Record<string, string>>; cwd: string; signal?: AbortSignal },
  pathEnv: string,
  resolve: (
    searchPath: string,
    installDirAllowed?: (dir: string) => boolean
  ) => Promise<StructuredAgentCommand>
): Promise<StructuredAgentCommand> {
  const passed = new Set<string>()
  // The lookup joins each folder with the name, so the same join names the folder it found.
  const holdsNamesake = (dir: string): boolean =>
    passed.has(dirname(join(normalizePathEntry(process.platform, dir.trim()), spec.command)))
  for (;;) {
    const found = await resolve(
      pathEnv
        .split(delimiter)
        .filter((dir) => !holdsNamesake(dir))
        .join(delimiter),
      passed.size > 0 ? (dir) => !holdsNamesake(dir) : undefined
    )
    if (!isAbsolute(found.command)) {
      if (passed.size === 0 || /[\\/]/.test(found.command)) {
        return found
      }
      throw onlyNamesakes(spec.command)
    }
    // Asked as a launch runs it: beside its own Node, so one PATH lists first cannot fail it (#10932).
    const env = await withCliRuntimeOnPathAsync(found.command, probe.env)
    const prefixArgs = [...found.prefixArgs, ...(spec.versionArgs ?? [])]
    // The run is shared, so a reader cancelled before it starts none, and one cancelled after only stops waiting.
    throwIfSignalAborted(probe.signal)
    const refuses = await waitForPromiseWithSignal(
      refusesVersion({ program: found.command, prefixArgs, cwd: probe.cwd, env }),
      probe.signal
    )
    if (!refuses) {
      return found
    }
    const folder = dirname(found.command)
    // A folder the search could not leave out would be found forever.
    if (passed.has(folder)) {
      throw onlyNamesakes(spec.command)
    }
    passed.add(folder)
  }
}
