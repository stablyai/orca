/** Desktop-selected accounts are pushed to owned WSL orcad hosts without account services.
 * Host-originated CLI/orchestration/automation/chat/generation/bare launches use the same per-distro account environment as desktop-originated launches. */
import { z } from 'zod'
import { AgentLaunchAccountEnv } from './agent-launch-account-env'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const HostAccountLaunchEnvParams = lazyZodSchema(() =>
  z
    .object({
      /** The distro whose accounts these are; names the owner in this host's messages. */
      wslDistro: z.string().trim().min(1).max(256),
      /** For a `claude` the host starts directly: the selected account's CLAUDE_CONFIG_DIR. */
      claude: AgentLaunchAccountEnv,
      /** For every other process: the pointer a typed `claude` follows, plus CODEX_HOME. */
      terminal: AgentLaunchAccountEnv
    })
    .strict()
)

export type HostAccountLaunchEnv = z.infer<typeof HostAccountLaunchEnvParams>

/** The owning desktop's "Check Claude usage" switch. */
export const HostClaudeUsageReadsParams = lazyZodSchema(() =>
  z.object({ allowed: z.boolean() }).strict()
)

/** The env a process for `agent` takes; `null` is a plain shell. */
export function hostAccountLaunchEnvFor(
  launchEnv: HostAccountLaunchEnv | null,
  agent: string | null | undefined
): Readonly<Record<string, string>> {
  if (!launchEnv) {
    return {}
  }
  return agent === 'claude' ? launchEnv.claude : launchEnv.terminal
}

export const ACCOUNTS_MANAGED_BY_DESKTOP_ERROR_CODE = 'accounts_managed_by_desktop'

const HOST_ACCOUNTS_MANAGED_BY_DESKTOP_PREFIX =
  'Accounts for this WSL host are managed in the Orca desktop app'

export function hostAccountsManagedByDesktopMessage(wslDistro: string): string {
  return `${HOST_ACCOUNTS_MANAGED_BY_DESKTOP_PREFIX}: Settings → AI Provider Accounts, with the ${wslDistro} (WSL) host selected.`
}

export function isHostAccountsManagedByDesktopMessage(message: string): boolean {
  return message.includes(HOST_ACCOUNTS_MANAGED_BY_DESKTOP_PREFIX)
}
