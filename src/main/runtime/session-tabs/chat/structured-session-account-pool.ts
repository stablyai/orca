import {
  applyStructuredChatWorkspaceTrust,
  structuredChatWorkspaceTrustDecision
} from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import { chatAccountPolicy } from '../../../../shared/agent-accounts/native-chat-account-routing'
import {
  ChatAccountAssignments,
  resolveChatPoolAccount
} from '../../../providers/accounts/chat-account-pool'
import { sameAutomaticSwitchSettings } from '../../../providers/accounts/automatic-switch-reason'
import { MANAGED_ACCOUNT_LANES } from '../../../providers/accounts/automatic-switch-adapter'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { OrcaRuntimeWithStructuredSessionCliWriterHost } from './structured-session-cli-writer-host'

export abstract class StructuredSessionAccountPool extends OrcaRuntimeWithStructuredSessionCliWriterHost {
  private readonly chatAssignments = {
    claude: new ChatAccountAssignments(),
    codex: new ChatAccountAssignments()
  }

  protected async chatPoolHome(record: AgentSessionRecord, launchDirectory?: string) {
    const { provider, location } = record
    if (!isNativeLocalLocation(location) || (provider !== 'claude' && provider !== 'codex')) {
      return null
    }
    const settings = this.requireStore().getSettings()
    const policy = chatAccountPolicy(settings, provider, record.sessionId)
    if (!policy) {
      return null
    }
    const launchEnv = this.structuredAgentLaunchEnv(provider, settings)
    const route = await resolveChatPoolAccount({
      record,
      provider,
      policy,
      settings,
      launching: launchDirectory !== undefined,
      launchEnv,
      assignments: this.chatAssignments[provider],
      observations: this.accounts.usageRateLimits()?.cachedAccountUsage(provider, true)
    })
    if (launchDirectory !== undefined) {
      if (provider === 'codex') {
        await this.accounts.prepareHostAgentLaunch(provider)
      }
      const prepared =
        provider === 'claude'
          ? await getClaudeProfileRouter()?.prepareAccount(route.accountId)
          : await this.prepareCodexStructuredLaunchFn?.({
              launchEnv,
              chatAccountId: route.accountId
            })
      if (
        !prepared ||
        normalizeRuntimePathForComparison(prepared) !==
          normalizeRuntimePathForComparison(route.home.path)
      ) {
        throw new Error('Could not prepare the requested chat account.')
      }
      if (provider === 'codex') {
        await applyStructuredChatWorkspaceTrust('codex', {
          workspacePath: launchDirectory,
          launchEnv,
          wslDistro: null,
          codexHome: prepared,
          settings,
          repoDecision: structuredChatWorkspaceTrustDecision(location, this.requireStore())
        })
      }
    }
    if (
      !sameAutomaticSwitchSettings(
        provider,
        settings,
        this.requireStore().getSettings(),
        MANAGED_ACCOUNT_LANES[provider]
      )
    ) {
      throw new Error('Account selection changed. Please retry.')
    }
    return { ...route, route: 'managed' as const, chatRouted: true as const }
  }

  /** This desktop selects the real System Default for Codex now: no managed account, and the
   *  installed read-only route keeps ~/.codex under the current launch overlay. Only a synchronous
   *  answer counts; any doubt is false. */
  codexSystemDefaultHomeSelected(): boolean {
    const read = this.resolveCodexStructuredLaunchHomeFn
    if (!read || process.versions.electron === undefined) {
      return false
    }
    const settings = this.requireStore().getSettings()
    if (normalizeCodexRuntimeSelection(settings).host !== null) {
      return false
    }
    try {
      const home = read({ launchEnv: this.structuredAgentLaunchEnv('codex', settings) })
      if (home instanceof Promise) {
        home.catch(() => {})
        return false
      }
      return home === null
    } catch {
      return false
    }
  }
}
