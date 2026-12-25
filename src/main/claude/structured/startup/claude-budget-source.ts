import { claudeCustomHeadersCarryCredential } from './claude-structured-init-proof'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function claudeBudgetRouteSupported(env: unknown): boolean {
  if (env !== undefined && !record(env)) {
    return false
  }
  const values = env ?? {}
  return (
    !values.ANTHROPIC_BASE_URL &&
    !claudeCustomHeadersCarryCredential(values.ANTHROPIC_CUSTOM_HEADERS) &&
    !['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some((key) =>
      Boolean(values[key])
    )
  )
}

export function claudeBudgetSettingsSupported(settings: unknown): boolean {
  return (
    record(settings) &&
    record(settings.effective) &&
    claudeBudgetRouteSupported(settings.effective.env)
  )
}
