/** An exact name, or one with a single `*`: Claude takes either as a rule for the tool. */
function toolNamePattern(tool: string): string {
  const letters = [...tool]
  const start = letters.reduceRight((rest, letter) => `(${letter}${rest})?`, '')
  const end = letters.reduce((rest, letter) => `(${rest}${letter})?`, '')
  return `${tool}|${start}\\*${end}`
}

const RULED_TOOLS = ['Bash', 'Edit', 'Read'].map(toolNamePattern).join('|')

/** What makes Claude ignore its skip variable, in settings JSON without whitespace. `grep -E`, PowerShell and
 *  JavaScript all read it. The list is from https://code.claude.com/docs/en/permission-modes ("Why the
 *  critical-path removal prompt stays on"), checked against 2.1.358: a `Write` or an empty `Bash()` rule is none. */
export const CLAUDE_SKIP_OFF_PATTERN = [
  String.raw`"PermissionRequest":\[\{`,
  String.raw`"(deny|ask)":\[(("([^"\\]|\\.)*"|[a-z0-9.]+),)*"(${RULED_TOOLS})("|\([^)])`,
  '"disableBypassPermissionsMode":"disable"',
  '"blockReadsOutsideWorkingDirectories":true'
].join('|')

const skipOff = new RegExp(CLAUDE_SKIP_OFF_PATTERN)

export function claudeSettingsTurnSkipOff(settings: object): boolean {
  return skipOff.test(JSON.stringify(settings))
}
