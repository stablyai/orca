import {
  normalizeAgentHookWriteTarget,
  type AgentHookWriteTarget
} from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import { parseHookPayloadForPrefetch } from '#shared/agent-hook-listener/hook-envelope'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { HookServerStartOptions } from '../transport/hook-server-start-options'

/** Which local agents' hooks this host takes, and who hears each pane's first one. */
export class LocalHookAdmission {
  private allowLocalHook: HookServerStartOptions['allowLocalHook']
  private hookPaneAgent: HookServerStartOptions['hookPaneAgent']
  private firstLocalHook: HookServerStartOptions['firstLocalHook']

  constructor(private readonly resolvePaneKey: (paneKey: string) => string) {}

  takeOptions(options: HookServerStartOptions | undefined): void {
    this.hookPaneAgent = options?.hookPaneAgent
    this.allowLocalHook = options?.allowLocalHook
    this.firstLocalHook = options?.firstLocalHook
  }

  updatePaneAgentReader(hookPaneAgent: HookServerStartOptions['hookPaneAgent']): void {
    this.hookPaneAgent = hookPaneAgent ?? this.hookPaneAgent
  }

  /** Answers whether another filter now decides. */
  updateFilter(
    allowLocalHook: HookServerStartOptions['allowLocalHook'],
    firstLocalHook: HookServerStartOptions['firstLocalHook']
  ): boolean {
    const changed = this.allowLocalHook !== allowLocalHook
    this.allowLocalHook = allowLocalHook
    this.firstLocalHook = firstLocalHook
    return changed
  }

  get filter(): HookServerStartOptions['allowLocalHook'] {
    return this.allowLocalHook
  }

  // OpenClaude shares Claude's route. Replay can precede restoration of the terminal title.
  private claudeHookAgent(body: unknown, paneKey?: string) {
    if (!isPlainRecord(body)) {
      return undefined
    }
    const payload =
      typeof body.payload === 'string'
        ? parseHookPayloadForPrefetch(body, body.payload)
        : body.payload
    if (isPlainRecord(payload) && typeof payload.transcript_path === 'string') {
      const home = /(?:^|[\\/])\.(openclaude|claude)[\\/]projects[\\/]/i.exec(
        payload.transcript_path
      )
      if (home) {
        return home[1].toLowerCase() === 'openclaude' ? 'openclaude' : 'claude'
      }
    }
    const paneAgent = paneKey ? this.hookPaneAgent?.(paneKey) : undefined
    return paneAgent === 'openclaude' || paneAgent === 'claude' ? paneAgent : undefined
  }

  private hookPaneKey(body: unknown) {
    return isPlainRecord(body) && typeof body.paneKey === 'string'
      ? this.resolvePaneKey(body.paneKey.trim())
      : undefined
  }

  acceptsClaudeRoute(body: unknown): boolean {
    return this.allowLocalHook?.('claude', this.hookPaneKey(body)) !== false
  }

  accepts(source: AgentHookSource, body: unknown, ownerPane?: string): boolean {
    if (!this.allowLocalHook) {
      return true
    }
    const paneKey = ownerPane ?? this.hookPaneKey(body)
    const agent = source === 'claude' ? this.claudeHookAgent(body, paneKey) : source
    return this.allowLocalHook(agent ?? 'claude', paneKey)
  }

  /** Tells a new profile, while it still waits, that `agent` reported in the pane. */
  notifyFirstFrom(agent: AgentHookWriteTarget | undefined, paneKey: string): void {
    this.firstLocalHook?.(paneKey, agent)
  }

  notifyFirst(source: AgentHookSource, body: unknown, paneKey: string): void {
    if (!this.firstLocalHook) {
      return
    }
    const agent = source === 'claude' ? (this.claudeHookAgent(body, paneKey) ?? 'claude') : source
    // Sources without installable hooks (Mistral Vibe) report no write target.
    this.firstLocalHook(paneKey, normalizeAgentHookWriteTarget(agent) ?? undefined)
  }
}
