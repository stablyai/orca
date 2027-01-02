/** The `find -name` glob the WSL guest script prunes on. */
export const SKILL_STAGING_GLOB = '.*.orca-*'

const SKILL_STAGING_NAME = /^\..+\.orca-/u

/**
 * Codex's temporary install and backup folders: a random six-character suffix, or its shared remote staging folder.
 * Plugin names cannot start with a dot; without one, six lowercase letters are a word such as `plugin-backup-helper`.
 */
const CODEX_PLUGIN_STAGING_NAME =
  /^(?:(?!plugin-[a-z]+-[a-z]{6}$)\.?plugin-(?:install|backup)-[A-Za-z0-9]{6}|\.remote-plugin-install-staging)$/u

// Spelled out because a range such as [a-z] depends on the guest's locale.
const LOWERCASE_LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const LETTER_OR_DIGIT = `[${LOWERCASE_LETTERS}ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789]`

/** The same names as a `find` test for the WSL guest script. */
export const CODEX_PLUGIN_STAGING_FIND_TEST = [
  "\\( -name '.remote-plugin-install-staging' -o",
  "\\( -name 'plugin-install-??????' -o -name '.plugin-install-??????'",
  "-o -name 'plugin-backup-??????' -o -name '.plugin-backup-??????' \\)",
  `-name '*${LETTER_OR_DIGIT.repeat(6)}'`,
  `\\( -name '.*' -o ! -name '*${`[${LOWERCASE_LETTERS}]`.repeat(6)}' \\) \\)`
].join(' ')

/** Claude Code parks replaced copies in `.trash` and an in-progress sync in `.staging`. */
export const CLAUDE_SYNC_SCRATCH_DIRECTORY_NAMES: readonly string[] = ['.trash', '.staging']

export function isCodexPluginStagingEntryName(name: string): boolean {
  return CODEX_PLUGIN_STAGING_NAME.test(name)
}

export function isSkillStagingEntryName(name: string): boolean {
  return SKILL_STAGING_NAME.test(name)
}

export function isClaudeSyncScratchDirectory(name: string): boolean {
  return CLAUDE_SYNC_SCRATCH_DIRECTORY_NAMES.includes(name)
}
