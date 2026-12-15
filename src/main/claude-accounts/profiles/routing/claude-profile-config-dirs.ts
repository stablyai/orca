import { isAbsolute, join, relative, resolve } from 'node:path'
import {
  getClaudeConfigDir,
  type ClaudeConfigDirs
} from '../../../../shared/agent-accounts/claude/claude-config-dirs'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import { checkClaudeConfigFolder } from '../claude-config-folder'
import {
  readUserClaudeConfigDir,
  readUserClaudeConfigDirAsSet,
  resolveClaudeDefaultHome
} from '../claude-profile-paths'
import { claudeProfileSourceChanged } from '../setup/claude-profile-source'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'

/** The config folders chosen in Settings, layered over the user's CLAUDE_CONFIG_DIR. */
export class ClaudeConfigDirRoutes {
  /** Read on every call: settings and the login-shell env change after construction. */
  constructor(
    private readonly read: () => {
      dirs: ClaudeConfigDirs | undefined
      dataRoot: string
      userHome: string
      env: NodeJS.ProcessEnv
    }
  ) {}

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

  /** Account folders are Orca's own; sharing from one would mix two logins' state. */
  isAccountFolder(dir: string): boolean {
    const suffix = relative(join(this.read().dataRoot, 'claude-profiles'), resolve(dir))
    return !suffix.startsWith('..') && !isAbsolute(suffix)
  }

  /** Never fall back from an unusable chosen folder: that would run without its setup or login. */
  async assertUsable(accountId: string | null): Promise<void> {
    const dir = this.chosen(accountId)
    if (dir && (await checkClaudeConfigFolder(dir))) {
      throw claudeProfileSetupFailed()
    }
  }

  sourceChanged(accountId: string, profileHome: string): Promise<boolean> {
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
