import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import type { runClaudeCommandProcess } from './sign-in/claude-command-process'

export function createClaudeProxiedLoginCommand(
  getSettings: () => NetworkProxySettings,
  runLoginCommand: () => typeof runClaudeCommandProcess
): typeof runClaudeCommandProcess {
  return (args, config, timeoutMs, options) => {
    const { httpProxyUrl, httpProxyBypassRules } = getSettings()
    return runLoginCommand()(args, config, timeoutMs, {
      ...options,
      networkProxySettings: { httpProxyUrl, httpProxyBypassRules }
    })
  }
}
