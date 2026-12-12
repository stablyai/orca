import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { AgentLaunchAccessConfiguration } from '../../../shared/agent-accounts/access/agent-access-policy'

function stringArgs(value: unknown): readonly string[] | null {
  return value === undefined
    ? []
    : Array.isArray(value) && value.every((arg) => typeof arg === 'string')
      ? value
      : null
}

export function nativeLaunchAccountConfiguration(
  provider: string,
  launch: unknown
): AgentLaunchAccessConfiguration {
  if (provider !== 'claude' && provider !== 'codex') {
    return { args: [] }
  }
  const value = isRecord(launch) ? launch : {}
  const args = stringArgs(provider === 'codex' ? value.args : value.prefixArgs)
  const options = isRecord(value.options) ? value.options : {}
  const extra = isRecord(options.extraArgs) ? options.extraArgs : {}
  const sources =
    provider === 'claude' && options.settingSources !== undefined
      ? stringArgs(options.settingSources)
      : undefined
  return {
    args:
      sources === undefined
        ? args
        : args && sources
          ? [...args, `--setting-sources=${sources.join(',')}`]
          : null,
    settings: [options.settings, ...(Object.hasOwn(extra, 'settings') ? [extra.settings] : [])]
  }
}
