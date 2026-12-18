import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { DSH_ACP_DIALECT } from '../acp/acp-dialects/dsh-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import {
  isValidEnvironmentVariableName,
  readEnvironmentVariable
} from '../../shared/shell/launch/environment-overlay'
import { deliverDshInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { ACP_CHAT_COMMAND_IGNORING_TERMINAL } from '../../shared/agent-launch/catalog/acp-chat-command-display'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { DSH_TRANSCRIPT_IMPORT } from './dsh-transcript-import'
import { readDshConfiguredModel, resolveDshHomeForEnv } from './dsh-configured-model'
import {
  DSH_ACP_BOOT_BARRIER_PATCH_ENTRIES,
  ensureDshAcpBootBarrierPatch,
  writeDshAcpBootBarrierPlugin
} from './dsh-acp-boot-barrier'

// Chats and terminals share DSH's session store under `$DSH_HOME/sessions`; `--resume` reopens by id.
const DSH_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['dsh'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: [],
      markers: ['-r', '--resume']
    })
}

function dshInstallDirectories(input: {
  env: Readonly<Record<string, string>>
  homePath: string
}): string[] {
  const { env, homePath } = input
  if (process.platform === 'darwin') {
    return [
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin',
      join(
        homePath,
        'Applications',
        'DeepSeek Harness.app',
        'Contents',
        'Resources',
        'runtime',
        'cli',
        'bin'
      ),
      join(homePath, '.local', 'bin'),
      '/usr/local/bin'
    ]
  }
  if (process.platform === 'win32') {
    const localAppData =
      readEnvironmentVariable(env, 'LOCALAPPDATA')?.trim() || join(homePath, 'AppData', 'Local')
    const programFiles = readEnvironmentVariable(env, 'ProgramFiles')?.trim() || 'C:\\Program Files'
    return [
      join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
      join(programFiles, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin')
    ]
  }
  return [join(homePath, '.local', 'bin'), '/usr/local/bin']
}

function dshSessionStorePatchEntries(sessionsRoot: string) {
  return [
    { id: 'session-persistence-jsonl', config: { root: sessionsRoot } },
    { id: 'session-query-sqlite', disabled: true }
  ]
}

/** Keeps a tool-free run's files in its own Orca run folder; `prepareSessionStore` adds the boot barrier. */
async function dshToolFreeSessionFolderArgs(folder: string): Promise<string[]> {
  const sessionsRoot = join(folder, 'sessions')
  await mkdir(sessionsRoot, { recursive: true, mode: 0o700 })
  const patchPath = join(folder, 'session-persistence.patch.json')
  await writeFile(patchPath, JSON.stringify(dshSessionStorePatchEntries(sessionsRoot)), {
    mode: 0o600
  })
  return ['--patch', patchPath]
}

/** Isolates a listing session's storage and ensures credentials finish loading before ACP starts. */
async function dshListingSessionFolderArgs(folder: string, args: string[]): Promise<string[]> {
  const sessionsRoot = join(folder, 'sessions')
  await mkdir(sessionsRoot, { recursive: true, mode: 0o700 })
  const barrierWritten = await writeDshAcpBootBarrierPlugin(folder)
    .then(() => true)
    .catch(() => false)
  const patchPath = join(folder, 'session-persistence.patch.json')
  const patch = JSON.stringify([
    ...dshSessionStorePatchEntries(sessionsRoot),
    ...(barrierWritten ? DSH_ACP_BOOT_BARRIER_PATCH_ENTRIES : [])
  ])
  await writeFile(patchPath, patch, { mode: 0o600 })
  return [...args, '--patch', patchPath]
}

const DSH_PERMISSION_MODE_ENV = 'DSH_PERMISSION_MODE'

// DSH reads this for its sandbox and approval policy; Chat permissions come from Orca.
export function scrubDshAcpEnvironment(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string[] {
  const isPermissionKey = (key: string): boolean =>
    platform === 'win32'
      ? key.toUpperCase() === DSH_PERMISSION_MODE_ENV
      : key === DSH_PERMISSION_MODE_ENV
  const removed = new Set<string>([DSH_PERMISSION_MODE_ENV])
  for (const key of Object.keys(env)) {
    const invalid = !isValidEnvironmentVariableName(key)
    if (invalid || isPermissionKey(key)) {
      delete env[key]
      if (!invalid) {
        removed.add(key)
      }
    }
  }
  for (const key of Object.keys(inherited)) {
    if (isPermissionKey(key)) {
      removed.add(key)
    }
  }
  return [...removed]
}

export const DSH_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'dsh',
  command: ACP_CHAT_COMMAND_IGNORING_TERMINAL.dsh.command,
  // The terminal agent's Command setting runs `dsh-tui`, not the official `dsh` ACP server.
  ignoreAgentCommandSetting: true,
  args: () => [...ACP_CHAT_COMMAND_IGNORING_TERMINAL.dsh.args],
  env: {},
  scrubEnvironment: (env, inherited) => scrubDshAcpEnvironment(env, inherited),
  dialect: DSH_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('dsh')?.loginCommand ?? [],
  account: directoryAccountBinding('DSH_HOME', (homePath) => join(homePath, '.dsh')),
  installDirectories: dshInstallDirectories,
  minimumVersions: ['0.2.0'],
  configuredModel: (env) => readDshConfiguredModel(env),
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    listsOnDemand: true,
    // DSH ACP does not emit `available_commands_update`.
    listsCommandsInChatFolder: false,
    argsInSessionFolder: dshListingSessionFolderArgs
  },
  modelConfigFiles: ({ env, homePath, directory }) => {
    const dshHome = resolveDshHomeForEnv(env, homePath)
    // DSH loads `<cwd>/.env` (the chat folder, or home when listing without one) plus $DSH_HOME/.env.
    return [
      join(directory, '.env'),
      join(dshHome, '.env'),
      join(dshHome, 'cordis.patch.yml'),
      join(dshHome, '.credentials.yaml'),
      join(dshHome, 'settings.yml'),
      join(dshHome, 'settings.yaml'),
      join(dshHome, 'storages', 'settings.json'),
      join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'),
      join(dshHome, 'profiles', 'acp', 'package.json'),
      join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')
    ]
  },
  instructions: deliverDshInstructions,
  prepareSessionStore: async ({ dataDirectory, assertCurrent }) => {
    const patchPath = await ensureDshAcpBootBarrierPatch(dataDirectory).catch(() => null)
    assertCurrent()
    return patchPath ? { args: ['--patch', patchPath] } : undefined
  },
  absoluteMcpCommands: true,
  transcriptImport: DSH_TRANSCRIPT_IMPORT,
  sessionHistory: DSH_SESSION_HISTORY,
  // DSH ACP implements session/resume without transcript replay and has no session/delete.
  resumePreference: 'resume',
  keepsEverySession: true,
  toolFreeSessionStoreArgs: dshToolFreeSessionFolderArgs
}
