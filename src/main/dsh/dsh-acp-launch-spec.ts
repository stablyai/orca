import { mkdir, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { DSH_ACP_DIALECT } from '../acp/acp-dialects/dsh-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import {
  dedupeWindowsDirectories,
  windowsEnvSubdirectories
} from '../acp/launch/acp-windows-install-directories'
import { deliverDshInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { DSH_TRANSCRIPT_IMPORT } from './dsh-transcript-import'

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

function resolveDshHomeForEnv(env: Readonly<Record<string, string>>, homePath: string): string {
  const configured = env.DSH_HOME?.trim()
  return configured ? configured : join(homePath, '.dsh')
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
    const trimmedHome = homePath.trim()
    const validHome = trimmedHome && win32.isAbsolute(trimmedHome) ? trimmedHome : null
    const cliBin = ['DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin']
    return dedupeWindowsDirectories([
      ...windowsEnvSubdirectories(
        env,
        'LOCALAPPDATA',
        validHome ? win32.join(validHome, 'AppData', 'Local') : null,
        'Programs',
        ...cliBin
      ),
      ...windowsEnvSubdirectories(env, 'ProgramFiles', 'C:\\Program Files', ...cliBin),
      ...windowsEnvSubdirectories(
        env,
        'APPDATA',
        validHome ? win32.join(validHome, 'AppData', 'Roaming') : null,
        'npm'
      )
    ])
  }
  return [join(homePath, '.local', 'bin'), '/usr/local/bin']
}

/** Redirects a listing session's persistence to Orca's temp folder so user history stays untouched. */
async function dshListingSessionFolderArgs(folder: string, args: string[]): Promise<string[]> {
  const sessionsRoot = join(folder, 'sessions')
  await mkdir(sessionsRoot, { recursive: true, mode: 0o700 })
  const patchPath = join(folder, 'listing-persistence.patch.json')
  const patch = JSON.stringify([
    { id: 'session-persistence-jsonl', config: { root: sessionsRoot } },
    { id: 'session-query-sqlite', disabled: true }
  ])
  await writeFile(patchPath, patch, { mode: 0o600 })
  return [...args, '--patch', patchPath]
}

export const DSH_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'dsh',
  command: 'dsh',
  // The terminal agent's Command setting runs `dsh-tui`, not the official `dsh` ACP server.
  ignoreAgentCommandSetting: true,
  args: () => ['--profile', 'acp'],
  env: {},
  dialect: DSH_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('dsh')?.loginCommand ?? [],
  account: directoryAccountBinding('DSH_HOME', (homePath) => join(homePath, '.dsh')),
  installDirectories: dshInstallDirectories,
  minimumVersions: ['0.2.0'],
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true,
    argsInSessionFolder: dshListingSessionFolderArgs
  },
  modelConfigFiles: ({ env, homePath }) => {
    const dshHome = resolveDshHomeForEnv(env, homePath)
    return [
      join(dshHome, 'cordis.patch.yml'),
      join(dshHome, '.credentials.yaml'),
      join(dshHome, 'settings.yml'),
      join(dshHome, 'storages', 'settings.json'),
      join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'),
      join(dshHome, 'profiles', 'acp', 'package.json')
    ]
  },
  instructions: deliverDshInstructions,
  absoluteMcpCommands: true,
  transcriptImport: DSH_TRANSCRIPT_IMPORT,
  sessionHistory: DSH_SESSION_HISTORY,
  // DSH ACP implements session/resume without transcript replay and has no session/delete.
  resumePreference: 'resume',
  keepsEverySession: true
}
