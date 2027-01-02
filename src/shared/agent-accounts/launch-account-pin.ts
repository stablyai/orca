/**
 * One launch's own account, set by the caller (a worker the coordinator gave an account) and read
 * by the spawn: it wins over the host's selected account for that launch only, so the host's
 * selection and every other pane stay as they were.
 */
export const CLAUDE_LAUNCH_ACCOUNT_PIN_ENV = 'ORCA_LAUNCH_CLAUDE_CONFIG_DIR'
export const CODEX_LAUNCH_ACCOUNT_PIN_ENV = 'ORCA_LAUNCH_CODEX_HOME'
/** The grant a paired coordinator put here for this launch: an id only. The spawn reads the
 *  login itself from the grant at the last step, so no captured launch env ever holds it. */
export const LAUNCH_ACCOUNT_GRANT_ENV = 'ORCA_LAUNCH_ACCOUNT_GRANT'

/** What a Claude on a coordinator's gateway grant turns off: traffic that would go around it. */
export const CLAUDE_GATEWAY_LAUNCH_SETTINGS: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
  DISABLE_AUTOUPDATER: '1'
}

type LaunchEnv = Readonly<Record<string, string | undefined>> | undefined

function pinnedPath(env: LaunchEnv, key: string): string | null {
  const value = env?.[key]
  // Only an absolute path: a relative one would resolve against the worktree.
  return value && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) ? value : null
}

export function claudeLaunchAccountPin(env: LaunchEnv): string | null {
  return pinnedPath(env, CLAUDE_LAUNCH_ACCOUNT_PIN_ENV)
}

export function codexLaunchAccountPin(env: LaunchEnv): string | null {
  return pinnedPath(env, CODEX_LAUNCH_ACCOUNT_PIN_ENV)
}

/** A granted Claude lead's teammates run on its grant too: its marker (the spawn adds the login)
 *  pinned to the lead's Claude home. Empty for a lead on no grant. */
export function grantedLeadTeammateEnv(leadEnv: LaunchEnv): Record<string, string> {
  const marker = leadEnv?.[LAUNCH_ACCOUNT_GRANT_ENV]
  // Before its spawn the lead holds the pin; after it, the pin became its CLAUDE_CONFIG_DIR.
  const home = claudeLaunchAccountPin(leadEnv) ?? pinnedPath(leadEnv, 'CLAUDE_CONFIG_DIR')
  if (!marker || !home) {
    return {}
  }
  return {
    [LAUNCH_ACCOUNT_GRANT_ENV]: marker,
    [CLAUDE_LAUNCH_ACCOUNT_PIN_ENV]: home,
    ...CLAUDE_GATEWAY_LAUNCH_SETTINGS
  }
}
