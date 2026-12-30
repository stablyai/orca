import { lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { MANAGED_DATA_ACCOUNT_RESUME_ENV } from '#shared/agent-launch/environment/managed-data-account-resume'
import { isOverlayOpenCodePluginCurrent } from '#shared/agent-launch/plugins/opencode/opencode-installed-plugin'
import { writeOverlayOpenCodePluginAtomically } from '#shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { getAgentLaunchExecutableName } from '#shared/agent-launch/startup/agent-command-line-intent'
import { resolveSetupAgentSequenceLaunchCommand } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { agentHookHostSettings } from '../../agent-hooks/installation/agent-hook-host-settings'
import { managedAccountLaunchEnvironment } from '../../managed-data-accounts/launch-environment'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { isSafeDescendCandidate } from '../../pty/scrollback/overlay-mirror'
import { readOpenCodeInlineConfigEnv, withOpenCodePlugin } from '../opencode-inline-config'
import { getStatusPluginManagedXdgSource } from '../status-hooks/plugin-source/status-plugin-managed-xdg-source'

const PLUGIN_ID = 'orca-opencode-account-folders'
const PACKAGE_JSON = `{"name":"${PLUGIN_ID}","type":"module","main":"./index.js","exports":{".":"./index.js"}}\n`
const PLUGIN_SOURCE = [
  ...getStatusPluginManagedXdgSource(),
  `export default { id: "${PLUGIN_ID}", async setup(ctx) {`,
  '  if (!hasManagedDataAccountXdg()) return async () => {};',
  '  const reg = await registerManagedDataAccountShellXdgHook(ctx?.shell);',
  '  return async () => { try { await reg?.dispose?.(); } catch {} };',
  '} };\n'
].join('\n')

export function applyOpenCodeAccountFoldersPluginEnv(
  env: Record<string, string>,
  envToDelete: string[],
  options: {
    launchAgent: TuiAgent | undefined
    command: string | undefined
    isDaemonHostSpawn: boolean
    settings: GlobalSettings | undefined
  }
): void {
  const exe =
    options.launchAgent ??
    getAgentLaunchExecutableName(resolveSetupAgentSequenceLaunchCommand(env, options.command))
  // OpenCode 1.x blocks first start installing @opencode-ai/plugin whenever any plugin is listed.
  const isV2 = (env.ORCA_OPENCODE_PLUGIN_API ?? (exe === 'opencode2' ? 'v2' : undefined)) === 'v2'
  if (
    (exe !== 'opencode' && exe !== 'opencode2') ||
    !isV2 ||
    isAgentStatusHooksEnabledForAgent(agentHookHostSettings(options.settings, false), exe)
  ) {
    return
  }
  const hasAccount = options.isDaemonHostSpawn
    ? env.ORCA_DATA_ACCOUNT_PROVIDER === 'opencode' &&
      Boolean(env.ORCA_DATA_ACCOUNT_DATA_HOME) &&
      env.XDG_DATA_HOME === env.ORCA_DATA_ACCOUNT_DATA_HOME
    : Boolean(
        managedAccountLaunchEnvironment(
          getManagedDataAccountService(),
          'opencode',
          env[MANAGED_DATA_ACCOUNT_RESUME_ENV]
        ).XDG_DATA_HOME
      )
  const dir = join(getAppEnvironment().getPath('userData'), PLUGIN_ID)
  const updated = hasAccount
    ? withOpenCodePlugin(readOpenCodeInlineConfigEnv(env, envToDelete), pathToFileURL(dir).href)
    : null
  if (updated === null) {
    return
  }
  try {
    mkdirSync(dir, { recursive: true })
    if (!isSafeDescendCandidate(lstatSync(dir))) {
      return
    }
    for (const [name, content] of [
      ['package.json', PACKAGE_JSON],
      ['index.js', PLUGIN_SOURCE]
    ]) {
      const filePath = join(dir, name)
      if (!isOverlayOpenCodePluginCurrent(filePath, content)) {
        writeOverlayOpenCodePluginAtomically(filePath, content)
      }
    }
  } catch (error) {
    console.warn('[OpenCode] Failed to prepare account folders plugin:', error)
    return
  }
  env.OPENCODE_CONFIG_CONTENT = updated
  const idx = envToDelete.indexOf('OPENCODE_CONFIG_CONTENT')
  if (idx !== -1) {
    envToDelete.splice(idx, 1)
  }
}
