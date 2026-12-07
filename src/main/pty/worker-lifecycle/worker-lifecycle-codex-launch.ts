import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  quoteStartupArg,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveCommandOnLocalPath } from '../../ipc/command-path/command-path-resolver'
import { parseAgentMcpConfigText } from '../../mcp-servers/agent-configs/agent-mcp-config-read'
import { agentMcpConfigLocations } from '../../mcp-servers/agent-configs/agent-mcp-config-locations'
import { codexTerminalMcpArgs } from '../../mcp-servers/terminal/codex-terminal-mcp-args'
import {
  effectiveLaunchEnv,
  withArgs,
  type TerminalMcpLaunch
} from '../../mcp-servers/terminal/terminal-mcp-delivery'
import {
  SERVER_NAME,
  unsupported,
  collision,
  plainArguments,
  assertKnownCodexPolicy
} from './worker-lifecycle-codex-command'
import { boundedText, nativeImage, pathIsSafe } from './worker-lifecycle-codex-image'
import { assertWorkerLifecycleCustodyPaths } from './worker-lifecycle-custody-paths'
import { codexStructuredLaunchArgs } from '../../codex/structured/launch/codex-structured-launch-args'

const brokerArguments = lazyZodSchema(() =>
  z
    .object({
      signedHelperPath: z.string().min(1),
      socketPath: z.string().min(1),
      pid: z.number().int().positive().max(0x7fffffff),
      version: z.number().int().nonnegative().max(0xffffffff)
    })
    .strict()
)

export type WorkerLifecycleCodexLaunchInput = {
  command: string
  shell: AgentStartupShell
  env: Readonly<Record<string, string>>
  envToDelete?: readonly string[]
  cwd: string
  executesOnThisHost: boolean
  freshTerminal: boolean
  customWrapper: boolean
  custodyPaths?: readonly string[]
  assertPolicySupported(input: {
    codexNativePath: string
    cwd: string
    env: Readonly<NodeJS.ProcessEnv>
    configPaths: readonly string[]
    probeArgs: readonly string[]
  }): Promise<void>
}

export type WorkerLifecycleCodexLaunch = {
  codexNativePath: string
  launcherPaths: string[]
  apply(input: z.infer<typeof brokerArguments>): Promise<string>
}

function hasReservedConfig(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const entries = Object.entries(value)
  return entries.some(
    ([key, entry]) =>
      (key === 'mcp_servers' &&
        entry !== null &&
        typeof entry === 'object' &&
        Object.hasOwn(entry, SERVER_NAME)) ||
      hasReservedConfig(entry)
  )
}

async function assertConfigAvailable(env: NodeJS.ProcessEnv, cwd: string): Promise<string[]> {
  const home = env.HOME || homedir()
  const codexHome = env.CODEX_HOME || join(home, '.codex')
  if (!pathIsSafe(home) || !pathIsSafe(codexHome)) {
    unsupported()
  }
  const locations = await agentMcpConfigLocations(
    'codex',
    { homeDir: home, env, platform: 'darwin' },
    cwd
  )
  const paths = new Set([
    ...locations.map(({ path }) => path),
    join(codexHome, 'config.toml'),
    '/etc/codex/config.toml'
  ])
  const custodyConfigPaths: string[] = []
  const missingConfigPaths: string[] = []
  const root = await knownProjectRoot(cwd)
  let directory = cwd
  for (let depth = 0; ; depth++) {
    if (depth >= 64) {
      unsupported()
    }
    paths.add(join(directory, '.codex', 'config.toml'))
    if (directory === root) {
      break
    }
    const parent = dirname(directory)
    if (parent === directory) {
      break
    }
    directory = parent
  }
  for (const path of paths) {
    let text: string
    try {
      text = await boundedText(path)
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        if (path !== join(cwd, '.codex', 'config.toml')) {
          missingConfigPaths.push(path)
        }
        continue
      }
      collision()
    }
    const config = parseAgentMcpConfigText(text, 'toml')
    if (!config || hasReservedConfig(config)) {
      collision()
    }
    assertKnownCodexPolicy(config)
    if (path !== join(cwd, '.codex', 'config.toml')) {
      custodyConfigPaths.push(path)
    }
  }
  await assertWorkerLifecycleCustodyPaths({
    cwd,
    env,
    possiblyMissingPaths: missingConfigPaths,
    custodyPaths: [
      codexHome,
      ...custodyConfigPaths,
      ...locations.filter(({ scope }) => scope === 'user').map(({ path }) => dirname(path))
    ]
  })
  return [...paths]
}

async function knownProjectRoot(cwd: string): Promise<string> {
  let directory = cwd
  for (let depth = 0; ; depth++) {
    if (depth >= 64) {
      unsupported()
    }
    try {
      const marker = join(directory, '.git')
      const info = await stat(marker)
      if (info.isFile() || (info.isDirectory() && (await stat(join(marker, 'HEAD'))))) {
        return directory
      }
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
        unsupported()
      }
    }
    const parent = dirname(directory)
    if (parent === directory) {
      return cwd
    }
    directory = parent
  }
}

/** Paths select code policy; only the subsequent native gate authenticates the running chain. */
export async function prepareWorkerLifecycleCodexLaunch(
  input: WorkerLifecycleCodexLaunchInput
): Promise<WorkerLifecycleCodexLaunch> {
  if (
    process.platform !== 'darwin' ||
    input.shell !== 'posix' ||
    !input.executesOnThisHost ||
    !input.freshTerminal ||
    input.customWrapper !== false ||
    !pathIsSafe(input.cwd)
  ) {
    unsupported()
  }
  const { tokens, probeArgs: policyArgs } = plainArguments(input.command, input.shell)
  const cwd = await realpath(input.cwd)
  const env = effectiveLaunchEnv(input)
  env.CODEX_HOME = env.ORCA_CODEX_HOME || env.CODEX_HOME || join(env.HOME || homedir(), '.codex')
  const entry = await resolveCommandOnLocalPath(tokens[0], { env, cwd })
  if (!entry || !pathIsSafe(entry)) {
    unsupported()
  }
  const selected = await nativeImage(entry, env, cwd)
  const custodyPaths = [...selected.custodyPaths, ...(input.custodyPaths ?? [])]
  await assertWorkerLifecycleCustodyPaths({ cwd, env, custodyPaths })
  const probeArgs = [
    ...codexStructuredLaunchArgs(policyArgs),
    '-c',
    'approval_policy="on-request"',
    '-c',
    'sandbox_mode="workspace-write"',
    '-c',
    'sandbox_workspace_write.network_access=false',
    '-c',
    'approvals_reviewer="user"',
    'app-server'
  ]
  const checkPolicy = async () => {
    const configPaths = await assertConfigAvailable(env, cwd)
    await input.assertPolicySupported({
      codexNativePath: selected.nativePath,
      cwd,
      env,
      configPaths,
      probeArgs
    })
  }
  await checkPolicy()
  const launch: TerminalMcpLaunch = {
    command: input.command,
    shell: input.shell,
    env,
    cwd,
    servers: [],
    token: null
  }
  return {
    codexNativePath: selected.nativePath,
    launcherPaths: selected.launchers,
    async apply(raw) {
      const pin = brokerArguments.parse(raw)
      if (
        !pathIsSafe(pin.signedHelperPath) ||
        !pathIsSafe(pin.socketPath) ||
        Buffer.byteLength(pin.socketPath) >= 104
      ) {
        unsupported()
      }
      await assertWorkerLifecycleCustodyPaths({
        cwd,
        env,
        custodyPaths: [...custodyPaths, pin.signedHelperPath, pin.socketPath]
      })
      await checkPolicy()
      const { args, skipped } = codexTerminalMcpArgs(
        [
          {
            name: SERVER_NAME,
            command: '/usr/bin/env',
            args: [
              '-i',
              pin.signedHelperPath,
              '--client',
              pin.socketPath,
              String(pin.pid),
              String(pin.version)
            ]
          }
        ],
        launch.shell
      )
      if (skipped.length) {
        unsupported()
      }
      const command = withArgs(launch, ['codex'], args)
      if (!command) {
        unsupported()
      }
      const home = quoteStartupArg(env.CODEX_HOME, input.shell)
      return `CODEX_HOME=${home} ORCA_CODEX_HOME=${home} ${command}`
    }
  }
}
