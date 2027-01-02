import { withoutFullAccessEnv } from '../../../../shared/agent-launch/permissions/agent-full-access-args'
import {
  buildLaunchProxyEnv,
  PROXY_ENVIRONMENT_KEYS
} from '../../../../shared/network/network-proxy'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { expandHomeEnv } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type StructuredAgentLaunchEnvSettings = Pick<
  GlobalSettings,
  'agentDefaultEnv' | 'httpProxyUrl' | 'httpProxyBypassRules'
>

/** Keep pushed CODEX_HOME only on Codex's own overlay; other chats get it at spawn composition. */
export function scopeHostAccountLaunchEnv(
  agent: string,
  accountEnv: Readonly<Record<string, string>>
): Readonly<Record<string, string>> {
  if (agent === 'codex' || !Object.hasOwn(accountEnv, 'CODEX_HOME')) {
    return accountEnv
  }
  const { CODEX_HOME: _omitted, ...scoped } = accountEnv
  return scoped
}

const EXPLICIT_LAUNCH_ENV_KEYS = Symbol('orca.explicitAgentLaunchEnvKeys')

/** The settings overlay with the host's account overlay for `agent` on top: the configured proxy, as
 * terminals get it, under the agent's own env and account. */
export function structuredAgentLaunchEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  accountEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const agentEnv = isTuiAgent(agent)
    ? expandHomeEnv(
        withoutFullAccessEnv(agent, resolveTuiAgentLaunchEnv(agent, settings), platform)
      )
    : {}
  const scopedAccountEnv = scopeHostAccountLaunchEnv(agent, accountEnv)
  const explicit = overlayEnvironmentVariables(
    overlayEnvironmentVariables({}, agentEnv, platform),
    scopedAccountEnv,
    platform
  )
  const env = { ...buildLaunchProxyEnv(settings, explicit, platform), ...explicit }
  // 标记真正来自 agent/账号覆盖层的键；buildLaunchProxyEnv 生成的全局代理默认值不算显式覆盖，
  // 这样项目代理可以替换全局代理，而用户显式设置的代理变量仍然优先。
  Object.defineProperty(env, EXPLICIT_LAUNCH_ENV_KEYS, {
    value: explicitProvenanceKeys(explicit, platform),
    enumerable: false
  })
  return env
}

/** buildLaunchProxyEnv 会把显式代理变量补齐为大小写两个别名，两个别名都属于显式覆盖。 */
function explicitProvenanceKeys(
  explicit: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): string[] {
  const keys = new Set(Object.keys(explicit))
  for (const key of Object.keys(explicit)) {
    const upper = key.toUpperCase()
    if (!PROXY_ENVIRONMENT_KEYS.includes(upper)) {
      continue
    }
    // 与 buildLaunchProxyEnv 的规则一致：非 Windows 只认全大写或全小写。
    if (platform !== 'win32' && key !== upper && key !== upper.toLowerCase()) {
      continue
    }
    for (const alias of PROXY_ENVIRONMENT_KEYS) {
      if (alias.toUpperCase() === upper) {
        keys.add(alias)
      }
    }
  }
  return [...keys]
}

/** 返回由 structuredAgentLaunchEnv 标记的显式键；普通对象返回 undefined，调用方按全部键视为显式。 */
export function explicitAgentLaunchEnvKeys(
  env: Readonly<Record<string, string>>
): readonly string[] | undefined {
  const marked = (env as { [EXPLICIT_LAUNCH_ENV_KEYS]?: readonly string[] })[
    EXPLICIT_LAUNCH_ENV_KEYS
  ]
  return Array.isArray(marked) ? marked : undefined
}

/** The same overlay for a launch that has no account binding yet. */
export function structuredAgentSettingsEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return structuredAgentLaunchEnv(agent, settings, {}, platform)
}
