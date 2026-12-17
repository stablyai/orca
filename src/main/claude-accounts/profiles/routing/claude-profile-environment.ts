import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import type { ClaudeAccountSelectionTarget } from '../../selection/runtime-selection'
import {
  readUserClaudeConfigDir,
  readUserClaudeConfigDirAsSet,
  resolveClaudeDefaultHome
} from '../claude-profile-paths'
import { ClaudeProfileHomesCache } from '../claude-profile-homes'
import { wslClaudeProfilePointer } from '../wsl/claude-profile-wsl-paths'
import { resolveLoginShellEnvironment } from '../../../startup/shell-environment/login-shell-environment'

/** Plain shells need the pointer even before the first managed account exists. */
export class ClaudeProfileEnvironment {
  readonly pointerPath: string
  readonly userHome: string
  protected readonly homesCache: ClaudeProfileHomesCache
  private readonly guestPointer: string
  private env: NodeJS.ProcessEnv
  readonly envReady: Promise<void>
  private resolved: boolean

  constructor(args: { dataRoot: string; userHome?: string; env?: NodeJS.ProcessEnv }) {
    this.homesCache = new ClaudeProfileHomesCache(args.dataRoot)
    this.pointerPath = join(args.dataRoot, 'claude-profiles', 'selected-host')
    this.guestPointer = `~/${wslClaudeProfilePointer(args.dataRoot)}`
    this.userHome = args.userHome ?? homedir()
    this.env = args.env ?? process.env
    // Dock launches lack CLAUDE_CONFIG_DIR exported by shell startup files.
    this.resolved = Boolean(args.env)
    this.envReady = args.env
      ? Promise.resolve()
      : resolveLoginShellEnvironment().then((env) => {
          this.env = env
          this.resolved = true
        })
  }

  get envResolved(): boolean {
    return this.resolved
  }

  userConfigDir(env = this.env): string | undefined {
    return readUserClaudeConfigDir(env)
  }

  systemDefaultHome(): string {
    return resolveClaudeDefaultHome(this.userHome, this.userConfigDir())
  }

  terminalEnv(target?: ClaudeAccountSelectionTarget): ClaudeEnvPatch {
    if (target?.runtime === 'wsl') {
      return { [CLAUDE_PROFILE_POINTER_ENV]: this.guestPointer }
    }
    // Save the user's value so the shell function can restore it on System default.
    const userConfigDir = readUserClaudeConfigDirAsSet(this.env)
    return {
      [CLAUDE_PROFILE_POINTER_ENV]: this.pointerPath,
      ...(userConfigDir ? { [CLAUDE_USER_CONFIG_DIR_ENV]: userConfigDir } : {})
    }
  }

  /** Async listing of every account folder on this host, cached by claude-profiles dir stat. */
  accountHomesAsync(options?: { strictErrors?: boolean }): Promise<string[]> {
    return this.homesCache.accountHomesAsync(options)
  }
}
