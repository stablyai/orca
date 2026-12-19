import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  getClaudeConfigDir,
  type ClaudeConfigDirs
} from '../../../../shared/agent-accounts/claude/claude-config-dirs'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import { checkClaudeConfigFolder, claudeConfigFolderProblemMessage } from '../claude-config-folder'
import {
  readUserClaudeConfigDir,
  readUserClaudeConfigDirAsSet,
  resolveClaudeDefaultHome
} from '../claude-profile-paths'
import {
  claudeProfileSourceChanged,
  readClaudeProfileSourceRecord
} from '../setup/claude-profile-source'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'

async function realpathExisting(resolved: string): Promise<string> {
  try {
    return await realpath(resolved)
  } catch {
    const parent = dirname(resolved)
    return parent === resolved ? resolved : join(await realpathExisting(parent), basename(resolved))
  }
}

async function canonical(path: string): Promise<string> {
  const real = await realpathExisting(resolve(path))
  // Case-insensitive volumes are the default on macOS and Windows; refusing too much is safe here.
  return process.platform === 'win32' || process.platform === 'darwin' ? real.toLowerCase() : real
}

function contains(parent: string, child: string): boolean {
  const suffix = relative(parent, child)
  return suffix === '' || (suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix))
}

/** The config folders chosen in Settings, layered over the user's CLAUDE_CONFIG_DIR. */
export class ClaudeConfigDirRoutes {
  /** `env` is read on every call: the login-shell env replaces the launch env once resolved. */
  constructor(
    private readonly settings: {
      getSettings: () => { claudeConfigDirs?: ClaudeConfigDirs }
      dataRoot: string
      userHome?: string
    },
    private readonly env: () => NodeJS.ProcessEnv,
    private readonly envReady: Promise<unknown>
  ) {}

  private readonly setupSources = new Map<string, string>()

  private read(): {
    dirs: ClaudeConfigDirs | undefined
    dataRoot: string
    userHome: string
    env: NodeJS.ProcessEnv
  } {
    return {
      dirs: this.settings.getSettings().claudeConfigDirs,
      dataRoot: this.settings.dataRoot,
      userHome: this.settings.userHome ?? homedir(),
      env: this.env()
    }
  }

  async ready(): Promise<void> {
    await this.envReady
  }

  /**
   * Shares a running setup only when it began for the account's current folders; one begun for
   * other folders is awaited and then run again, so a new choice is never skipped.
   */
  setUpOnce<T>(
    accountId: string,
    setups: Map<string, Promise<T>>,
    run: (accountConfigDir: string | undefined) => Promise<T>,
    again: () => Promise<T>,
    onlyIfExisting = false
  ): Promise<T> {
    const dirs = this.setupDirs(accountId)
    const source = JSON.stringify({ ...dirs, onlyIfExisting })
    const running = setups.get(accountId)
    if (running) {
      return this.setupSources.get(accountId) === source
        ? running
        : running.catch(() => undefined).then(again)
    }
    this.setupSources.set(accountId, source)
    const started = run(dirs.accountConfigDir).finally(() => {
      if (setups.get(accountId) === started) {
        setups.delete(accountId)
        this.setupSources.delete(accountId)
      }
    })
    setups.set(accountId, started)
    return started
  }

  /** null addresses System default. */
  chosen(accountId: string | null): string | undefined {
    return getClaudeConfigDir(this.read().dirs, accountId)
  }

  /** The folder accounts use when none is chosen: the user's CLAUDE_CONFIG_DIR, else ~/.claude. */
  inherited(): string {
    const { userHome, env } = this.read()
    return resolveClaudeDefaultHome(userHome, readUserClaudeConfigDir(env))
  }

  /** The folder an account shares skills, agents, hooks, plugins, CLAUDE.md and settings from. */
  account(accountId: string): string {
    const chosen = this.chosen(accountId)
    return chosen ? resolve(chosen) : this.inherited()
  }

  /** System default's CLAUDE_CONFIG_DIR, undefined meaning ~/.claude. */
  systemDefault(): string | undefined {
    const chosen = this.chosen(null)
    return chosen ? resolve(chosen) : readUserClaudeConfigDir(this.read().env)
  }

  /** The user's shell exports CLAUDE_CONFIG_DIR, which a terminal's `claude` treats as its own folder. */
  inheritsShellConfigDir(): boolean {
    return readUserClaudeConfigDirAsSet(this.read().env) !== undefined
  }

  /** Account folders are Orca's own: a folder inside them, or holding them, would mix logins. */
  async overlapsAccountFolders(dir: string): Promise<boolean> {
    const { dataRoot } = this.read()
    const [folder, root] = await Promise.all([
      canonical(dir),
      canonical(join(dataRoot, 'claude-profiles'))
    ])
    return contains(root, folder) || contains(folder, root)
  }

  /** Never fall back from an unusable chosen folder: that would run without its setup or login. */
  async assertUsable(accountId: string | null): Promise<void> {
    const dir = this.chosen(accountId)
    const problem = dir ? await checkClaudeConfigFolder(dir) : null
    if (dir && problem) {
      throw claudeProfileSetupFailed(claudeConfigFolderProblemMessage(dir, problem))
    }
  }

  async sourceChanged(
    accountId: string,
    profileHome: string,
    envResolved = true
  ): Promise<boolean> {
    // Before the shell env resolves the inherited folder is unknown, but a pending switch is not.
    if (!envResolved && this.chosen(accountId) === undefined) {
      return (await readClaudeProfileSourceRecord(profileHome))?.pendingSource !== undefined
    }
    return claudeProfileSourceChanged(profileHome, this.account(accountId), this.inherited())
  }

  setupDirs(accountId: string): { userConfigDir?: string; accountConfigDir?: string } {
    return {
      userConfigDir: readUserClaudeConfigDir(this.read().env),
      accountConfigDir: this.chosen(accountId)
    }
  }

  /** The shell function restores ORCA_CLAUDE_USER_CONFIG_DIR on System default only when CLAUDE_CONFIG_DIR is set. */
  terminalEnv(pointerPath: string): ClaudeEnvPatch {
    const chosen = this.chosen(null)
    const user = chosen ?? readUserClaudeConfigDirAsSet(this.read().env)
    return {
      [CLAUDE_PROFILE_POINTER_ENV]: pointerPath,
      ...(user ? { [CLAUDE_USER_CONFIG_DIR_ENV]: user } : {}),
      ...(chosen ? { CLAUDE_CONFIG_DIR: chosen } : {})
    }
  }
}
