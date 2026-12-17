/** Claude turns its CLAUDE_CODE_* switches on only for these values. */
export function isClaudeEnvSwitchOn(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes(value?.trim().toLowerCase() ?? '')
}
