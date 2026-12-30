import {
  GENERIC_PROCESS_NAME_AGENTS,
  isAgentForegroundWrapperProcess,
  isExpectedAgentProcess,
  recognizeAgentProcess,
  recognizeCustomCliAgentProcess
} from '../../../../shared/agent-status/process/agent-process-recognition'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { isOpenCodeNativeTitle } from '../../../../shared/agent-status/title/providers/opencode-terminal-title'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import { isKnownReadyPromptPreview } from '../wait/terminal-wait-detection'
import { readTerminalWaitText } from '../wait/terminal-wait-tail-state'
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
  ptyTitleProvesAgentPresence,
  type TitleDisplayClear
} from '../../workspaces/process-listing/runtime-worktree-status-projection'

const WRAPPER_RETRY_INTERVAL_MS = 150
const WRAPPER_RETRY_TIMEOUT_MS = 6_500

type RuntimeTerminalAgentPresenceDependencies = {
  /** A structured agent session of this runtime; it has no pane, so no PTY probe can see it. */
  isLiveStructuredAgent?(handle: string): boolean
  getLivePty(handle: string): RuntimePtyWorktreeRecord | null
  getLiveLeaf(handle: string): RuntimeLeafRecord
  getPrimaryLeaf(ptyId: string): RuntimeLeafRecord | null
  getTrackedPty(ptyId: string): RuntimePtyWorktreeRecord | null
  getTabTitle(tabId: string): string | null
  getForegroundProcess(ptyId: string): Promise<string | null> | null
  confirmForegroundProcess(ptyId: string): Promise<string | null> | null
  shellProvenInFront(ptyId: string): Promise<boolean>
  /** The stale-working timer's display-only clear of the PTY's own title, if one stands. */
  getTitleDisplayClear(ptyId: string): TitleDisplayClear | null
}

export type RuntimeTerminalAgentPresenceOptions = {
  retryForegroundWrappers?: boolean
  /** Foreground identity the caller already confirmed; skips the provider's cached read. */
  foregroundProcess?: string | null
  /** Reports the live agent observed during this presence check without an extra foreground read. */
  onObservedAgent?: (agent: TerminalAgent) => void
}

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
      if (
        trackedPty
          ? ptyTitleProvesAgentPresence(trackedPty, paneTitle, paneClassification)
          : agentTitleProvesAgentPresence(paneTitle, paneClassification)
      ) {
        return true
      }
      const tabTitle = this.deps.getTabTitle(leaf.tabId)
      const tabClassification = paneTitle === null ? classifyAgentTitle(tabTitle) : 'neutral'
      if (
        trackedPty
          ? ptyTitleProvesAgentPresence(trackedPty, tabTitle, tabClassification)
          : agentTitleProvesAgentPresence(tabTitle, tabClassification)
      ) {
        return true
      }
      const markerTitle = paneTitle ?? tabTitle
      const waitText = readTerminalWaitText(leaf)
      if (
        !isOpenCodeNativeTitle(markerTitle) &&
        isKnownReadyPromptPreview(waitText) &&
        !(leaf.ptyId && (await this.shellProvenInFront(leaf.ptyId, options)))
      ) {
        return true
      }
      if (leaf.lastAgentStatus !== null && paneTitle === null && tabTitle === null) {
        return true
      }
      if (!leaf.ptyId) {
        return false
      }
      const foreground = await this.readForegroundProcess(leaf.ptyId, options)
      if (!foreground) {
        return false
      }
      const suppressClaude =
        paneClassification === 'management' || tabClassification === 'management'
      if (suppressClaude && isExpectedAgentProcess(foreground, 'claude')) {
        return false
      }
      return await this.isRecognizedForegroundAgentProcess(
        leaf.ptyId,
        foreground,
        suppressClaude,
        options.retryForegroundWrappers !== false,
        options.onObservedAgent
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
    if (ptyTitleProvesAgentPresence(pty, leafTitle, leafClassification)) {
      return true
    }
    const ptyTitle = getLatestAgentCandidateTitle(
      { title: pty.title, updatedAt: pty.titleUpdatedAt },
      { title: pty.lastOscTitle, updatedAt: pty.lastOscTitleAt }
    )
    const ptyClassification = classifyAgentTitle(ptyTitle)
    if (leafTitle === null && ptyTitleProvesAgentPresence(pty, ptyTitle, ptyClassification)) {
      return true
    }
    const managementClassification = classifyLatestAgentTitle({
      title: pty.managementTitle,
      updatedAt: pty.managementTitleAt
    })
    const markerTitle = leafTitle ?? ptyTitle
    if (
      isOpenCodeNativeTitle(markerTitle) &&
      (pty.launchAgent === 'opencode' || pty.launchAgent === 'opencode2')
    ) {
      return true
    }
    const waitText = readTerminalWaitText(pty)
    // Why: a ready header an exited agent left in the tail must not outrank a shell the host proves in front.
    if (
      !isOpenCodeNativeTitle(markerTitle) &&
      isKnownReadyPromptPreview(waitText) &&
      !(await this.shellProvenInFront(pty.ptyId, options))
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
    const foreground = await this.readForegroundProcess(pty.ptyId, options)
    if (!foreground) {
      return false
    }
    const suppressClaude =
      leafTitle !== null
        ? leafClassification === 'management'
        : managementClassification === 'management'
    if (suppressClaude && isExpectedAgentProcess(foreground, 'claude')) {
      return false
    }
    return await this.isRecognizedForegroundAgentProcess(
      pty.ptyId,
      foreground,
      suppressClaude,
      options.retryForegroundWrappers !== false,
      options.onObservedAgent
    )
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

  private async shellProvenInFront(
    ptyId: string,
    options: RuntimeTerminalAgentPresenceOptions
  ): Promise<boolean> {
    const foreground = await this.readForegroundProcess(ptyId, options)
    // Why: a shell name can be stale or unproven, so only the host's own read of the foreground counts.
    return !!foreground && isShellProcess(foreground) && (await this.deps.shellProvenInFront(ptyId))
  }

  private async isRecognizedForegroundAgentProcess(
    ptyId: string,
    foregroundProcess: string,
    suppressClaude: boolean,
    retryForegroundWrappers: boolean,
    onObservedAgent?: (agent: TerminalAgent) => void
  ): Promise<boolean> {
    const wrapper = isAgentForegroundWrapperProcess(foregroundProcess)
    // Why: macOS p_comm names the native Claude install by its version directory (`2.1.310`).
    const recognizeForeground = (name: string | null | undefined) => {
      const builtIn = recognizeAgentProcess(name)
      if (builtIn) {
        return { ...builtIn, builtIn: true as const }
      }
      const custom = recognizeCustomCliAgentProcess(name)
      return custom ? { ...custom, builtIn: false as const } : null
    }
    const recognized =
      recognizeForeground(foregroundProcess) ??
      (retryForegroundWrappers && !wrapper && !isShellProcess(foregroundProcess)
        ? recognizeForeground(await this.deps.confirmForegroundProcess(ptyId))
        : null)
    if (recognized) {
      if (suppressClaude && isExpectedAgentProcess(recognized.processName, 'claude')) {
        return false
      }
      if (recognized.builtIn && !GENERIC_PROCESS_NAME_AGENTS.has(recognized.agent)) {
        onObservedAgent?.(recognized.agent)
      }
      return true
    }
    if (!wrapper || !retryForegroundWrappers) {
      return false
    }
    const startedAt = Date.now()
    while (Date.now() - startedAt < WRAPPER_RETRY_TIMEOUT_MS) {
      await new Promise((resolve) => setTimeout(resolve, WRAPPER_RETRY_INTERVAL_MS))
      const refreshed = await this.deps.getForegroundProcess(ptyId)
      const refreshedRecognition = recognizeForeground(refreshed)
      if (refreshedRecognition) {
        if (suppressClaude && isExpectedAgentProcess(refreshedRecognition.processName, 'claude')) {
          return false
        }
        if (
          refreshedRecognition.builtIn &&
          !GENERIC_PROCESS_NAME_AGENTS.has(refreshedRecognition.agent)
        ) {
          onObservedAgent?.(refreshedRecognition.agent)
        }
        return true
      }
      if (!refreshed || !isAgentForegroundWrapperProcess(refreshed)) {
        return false
      }
    }
    return false
  }
}
