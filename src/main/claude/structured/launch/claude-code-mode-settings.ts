import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-types'

const CLAUDE_CODE_MODE_ENV = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'

export function withClaudeCodeMode(
  settings: ClaudeStructuredSdkOptions['settings']
): ClaudeStructuredSdkOptions['settings'] {
  const overlay = typeof settings === 'object' ? settings : {}
  return { ...overlay, env: { ...overlay.env, [CLAUDE_CODE_MODE_ENV]: '1' } }
}

export function runsClaudeCodeMode(
  options: Pick<ClaudeStructuredSdkOptions, 'settings'> | undefined
): boolean {
  const settings = options?.settings
  return typeof settings === 'object' && settings.env?.[CLAUDE_CODE_MODE_ENV] === '1'
}
