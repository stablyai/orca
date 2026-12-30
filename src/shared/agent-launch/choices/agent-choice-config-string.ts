import { parseToml } from '../../toml/toml-parser'

/** CLI config values are TOML scalars, with invalid TOML falling back to a literal string. */
export function agentChoiceConfigString(value: string): string | undefined {
  try {
    const scalar = parseToml(`value=${value}`)
    return Object.keys(scalar).length === 1 && typeof scalar.value === 'string'
      ? scalar.value
      : undefined
  } catch {
    return value.trim().replace(/^["']+|["']+$/g, '')
  }
}
