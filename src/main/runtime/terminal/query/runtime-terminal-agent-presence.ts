import { isOpenCodeNativeTitle } from '../../../../shared/agent-status/title/providers/opencode-terminal-title'
import { isKnownReadyPromptPreview } from '../wait/terminal-wait-detection'
import { readTerminalWaitText } from '../wait/terminal-wait-tail-state'
import {
  candidatesRequireVerification,
  verifyForegroundAgentRunning
} from './verified-foreground-agent'
import type {
  RuntimeTerminalAgentPresenceDependencies,
  RuntimeTerminalAgentPresenceOptions
} from './runtime-terminal-agent-presence-dependencies'
export type { RuntimeTerminalAgentPresenceOptions } from './runtime-terminal-agent-presence-dependencies'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import {
  agentTitleProvesAgentPresence,
  classifyAgentTitle,
  classifyLatestAgentTitle,
  getLatestAgentCandidateTitle,
  getLatestLeafTitle,
  getLeafDisplayRecord,
  getPtyDisplayRecord,
  ptyTitleProvesAgentPresence
} from '../../workspaces/process-listing/runtime-worktree-status-projection'

export class RuntimeTerminalAgentPresence {
  constructor(private readonly deps: RuntimeTerminalAgentPresenceDependencies) {}

  async isRunning(
    handle: string,
    options: RuntimeTerminalAgentPresenceOptions = {}
  ): Promise<boolean> {
    // Resolve structured sessions before PTY probes: they are agents without panes and otherwise falsely become no_agent_detected on inject.
    if (this.deps.isLiveStructuredAgent?.(handle)) {
      return true
    }
    try {
      // Presence follows display records; after stale cwd-spinner clearing, foreground evidence decides whether an agent remains.
      const pty = this.deps.getLivePty(handle)
      if (pty) {
        const clear = this.deps.getTitleDisplayClear(pty.ptyId)
        const leaf = this.deps.getPrimaryLeaf(pty.ptyId)
        return await this.isPtyRunning(
          getPtyDisplayRecord(pty, clear),
          leaf ? getLeafDisplayRecord(leaf, clear) : null,
          options
        )
      }
      const liveLeaf = this.deps.getLiveLeaf(handle)
      const leaf = getLeafDisplayRecord(
        liveLeaf,
        liveLeaf.ptyId ? this.deps.getTitleDisplayClear(liveLeaf.ptyId) : null
      )
      const trackedPty = leaf.ptyId ? this.deps.getTrackedPty(leaf.ptyId) : null
      const paneTitle = getLatestLeafTitle(leaf, null)
      const paneClassification = classifyAgentTitle(paneTitle)
      const tabTitle = this.deps.getTabTitle(leaf.tabId)
      const tabClassification = paneTitle === null ? classifyAgentTitle(tabTitle) : 'neutral'
      const requiresVerification = candidatesRequireVerification(trackedPty, options, [
        paneTitle,
        tabTitle
      ])
      if (!requiresVerification) {
        if (
          trackedPty
            ? ptyTitleProvesAgentPresence(trackedPty, paneTitle, paneClassification)
            : agentTitleProvesAgentPresence(paneTitle, paneClassification)
        ) {
          return true
        }
        if (
          trackedPty
            ? ptyTitleProvesAgentPresence(trackedPty, tabTitle, tabClassification)
            : agentTitleProvesAgentPresence(tabTitle, tabClassification)
        ) {
          return true
        }
        const markerTitle = paneTitle ?? tabTitle
        if (
          !isOpenCodeNativeTitle(markerTitle) &&
          isKnownReadyPromptPreview(readTerminalWaitText(leaf))
        ) {
          return true
        }
        if (leaf.lastAgentStatus !== null && paneTitle === null && tabTitle === null) {
          return true
        }
      }
      if (!leaf.ptyId) {
        return false
      }
      const foreground = await this.readForegroundProcess(leaf.ptyId, options)
      const suppressClaude =
        paneClassification === 'management' || tabClassification === 'management'
      return await this.isForegroundAgentRunning(
        leaf.ptyId,
        trackedPty,
        foreground,
        suppressClaude,
        options,
        requiresVerification
      )
    } catch {
      return false
    }
  }

  private async isPtyRunning(
    pty: RuntimePtyWorktreeRecord,
    leaf: RuntimeLeafRecord | null,
    options: RuntimeTerminalAgentPresenceOptions
  ): Promise<boolean> {
    const leafTitle = leaf
      ? getLatestAgentCandidateTitle(
          { title: leaf.paneTitle, updatedAt: leaf.paneTitleUpdatedAt },
          { title: leaf.lastOscTitle, updatedAt: leaf.lastOscTitleAt }
        )
      : null
    const leafClassification = classifyAgentTitle(leafTitle)
    const ptyTitle = getLatestAgentCandidateTitle(
      { title: pty.title, updatedAt: pty.titleUpdatedAt },
      { title: pty.lastOscTitle, updatedAt: pty.lastOscTitleAt }
    )
    const ptyClassification = classifyAgentTitle(ptyTitle)
    const managementClassification = classifyLatestAgentTitle({
      title: pty.managementTitle,
      updatedAt: pty.managementTitleAt
    })
    const requiresVerification = candidatesRequireVerification(pty, options, [leafTitle, ptyTitle])
    if (!requiresVerification) {
      if (ptyTitleProvesAgentPresence(pty, leafTitle, leafClassification)) {
        return true
      }
      if (leafTitle === null && ptyTitleProvesAgentPresence(pty, ptyTitle, ptyClassification)) {
        return true
      }
      const markerTitle = leafTitle ?? ptyTitle
      if (
        isOpenCodeNativeTitle(markerTitle) &&
        (pty.launchAgent === 'opencode' || pty.launchAgent === 'opencode2')
      ) {
        return true
      }
      if (
        !isOpenCodeNativeTitle(markerTitle) &&
        isKnownReadyPromptPreview(readTerminalWaitText(pty))
      ) {
        return true
      }
      if (
        pty.lastAgentStatus !== null &&
        leafTitle === null &&
        ptyTitle === null &&
        managementClassification !== 'management'
      ) {
        return true
      }
    }
    const foreground = await this.readForegroundProcess(pty.ptyId, options)
    const suppressClaude =
      leafTitle !== null
        ? leafClassification === 'management'
        : managementClassification === 'management'
    return await this.isForegroundAgentRunning(
      pty.ptyId,
      pty,
      foreground,
      suppressClaude,
      options,
      requiresVerification
    )
  }

  private isForegroundAgentRunning(
    ptyId: string,
    pty: RuntimePtyWorktreeRecord | null,
    foreground: string | null,
    suppressClaude: boolean,
    options: RuntimeTerminalAgentPresenceOptions,
    requiresVerification: boolean
  ): Promise<boolean> {
    return verifyForegroundAgentRunning({
      ptyId,
      pty,
      foreground,
      suppressClaude,
      options,
      requiresVerification,
      getForegroundProcess: (id) => this.deps.getForegroundProcess(id),
      confirmForegroundProcess: (id) => this.deps.confirmForegroundProcess(id),
      inspectProcess: this.deps.inspectProcess?.bind(this.deps)
    })
  }

  private async readForegroundProcess(
    ptyId: string,
    options: RuntimeTerminalAgentPresenceOptions
  ): Promise<string | null> {
    if (options.foregroundProcess !== undefined) {
      return options.foregroundProcess
    }
    return await this.deps.getForegroundProcess(ptyId)
  }
}
