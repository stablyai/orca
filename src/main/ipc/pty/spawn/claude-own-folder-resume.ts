import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import {
  claudeConfigFolderKey,
  claudeTranscriptConfigDir,
  resolveClaudePaneFolder
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import { unwrapAgentCommandSlice } from '../../../../shared/agent-launch/startup/agent-command-setup-prefix'
import {
  claudeResumeFolderPrefix,
  isClaudeLaunchWord
} from '../../../../shared/agent-launch/startup/claude-resume-folder'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import {
  readUserClaudeConfigDir,
  resolveClaudeDefaultHome
} from '../../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { nameLocalTypedLineShell } from '../../../runtime/terminal/launch/agent-launch-typed-line-shell'
import { resolveLoginShellEnvironment } from '../../../startup/shell-environment/login-shell-environment'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

type OwnFolderResumeInput = Pick<PtySpawnLaunchOptionsInput, 'shellOverride' | 'getSettings'> & {
  args: Pick<
    PtySpawnLaunchOptionsInput['args'],
    'connectionId' | 'resumeOrigin' | 'resumeProviderSession'
  >
}

/**
 * A pane restored from saved facts reruns a bare `claude --resume <id>`, which misses a conversation
 * kept in a CLAUDE_CONFIG_DIR only the user's own launch named (#26499). Decided on the host that
 * runs the pane, which alone knows its default folder, its accounts' folders and its shell.
 */
export async function withClaudeOwnFolderResume(
  input: OwnFolderResumeInput,
  command: string | undefined,
  agent: string | undefined,
  shell: AgentStartupShell,
  paneEnv: NodeJS.ProcessEnv
): Promise<string | undefined> {
  const { connectionId, resumeOrigin, resumeProviderSession } = input.args
  if (
    !command ||
    agent !== 'claude' ||
    resumeOrigin !== 'saved' ||
    connectionId ||
    command.includes('CLAUDE_CONFIG_DIR=')
  ) {
    return command
  }
  const settings = input.getSettings?.()
  const { start } = unwrapAgentCommandSlice(command, shell)
  const [launchWord = ''] = command.slice(start).split(/\s/, 1)
  const transcriptPath = normalizeAgentProviderSession(resumeProviderSession)?.transcriptPath
  const configDir = claudeTranscriptConfigDir(transcriptPath)
  const prefix =
    configDir &&
    claudeResumeFolderPrefix(
      { kind: 'config-dir', configDir },
      shell,
      nameLocalTypedLineShell({
        isRemote: false,
        shellOverride: input.shellOverride,
        defaultShellSetting: settings?.terminalDefaultShell
      })
    )
  if (
    !prefix ||
    !isAbsolute(configDir) ||
    !isClaudeLaunchWord(launchWord) ||
    namesFolder(readEnvironmentVariable(paneEnv, 'CLAUDE_CONFIG_DIR'), configDir) ||
    !(await isUsersOwnFolder(
      configDir,
      readEnvironmentVariable(paneEnv, 'HOME'),
      transcriptPath,
      settings?.claudeManagedAccounts ?? []
    ))
  ) {
    return command
  }
  return `${command.slice(0, start)}${prefix}${command.slice(start)}`
}

/** A pane that already names the folder keeps its spelling: Claude's macOS login is stored under it. */
function namesFolder(named: string | undefined, folder: string): boolean {
  return !!named && claudeConfigFolderKey(resolve(named)) === claudeConfigFolderKey(resolve(folder))
}

/** Neither a home's default folder, which signs in differently once named, nor an Orca account's. */
async function isUsersOwnFolder(
  configDir: string,
  paneHome: string | undefined,
  transcriptPath: string | undefined,
  savedAccounts: Parameters<typeof resolveClaudePaneFolder>[1]
): Promise<boolean> {
  if (
    [homedir(), paneHome].some(
      (home) => home && namesFolder(resolveClaudeDefaultHome(home), configDir)
    )
  ) {
    return false
  }
  const systemDefaultHome = resolveClaudeDefaultHome(
    homedir(),
    readUserClaudeConfigDir(await resolveLoginShellEnvironment())
  )
  const kind = resolveClaudePaneFolder(
    transcriptPath,
    savedAccounts,
    { accounts: [], systemDefaultHome },
    process.platform
  )?.kind
  const accountHomes = (await getClaudeProfileRouter()?.accountHomesAsync()) ?? []
  return (
    kind === 'own-folder' &&
    !accountHomes.includes(claudeConfigFolderKey(configDir)) &&
    access(configDir).then(
      () => true,
      () => false
    )
  )
}
