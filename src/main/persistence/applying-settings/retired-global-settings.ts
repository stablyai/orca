export type RetiredGlobalSettings = {
  agentNativeChatPermissionModes?: unknown
  setupScriptLaunchMode?: unknown
  terminalScrollbackBytes?: unknown
  enableGitHubAttribution?: unknown
  showAgentsSidebar?: unknown
  // Older builds interpret an absent managed-server switch as off.
  experimentalManagedServers?: unknown
  // Remove legacy settings secrets now owned by the main-process credential store.
  opencodeGoApiKey?: unknown
  experimentalStructuredNativeChat?: unknown
  openAgentTabsInChatByDefault?: unknown
  // Chat UI left Experimental; the per-agent Chat | CLI choice decides what opens.
  experimentalNativeChat?: unknown
  orchestrationHeartbeatsEnabled?: unknown
  orchestrationHeartbeatIntervalMinutes?: unknown
  // Full-access plugins now need only their own approval.
  pluginFullAccessEnabled?: unknown
  // Extensions left Experimental and default on; browserExtensionsEnabled replaces this.
  experimentalBrowserExtensions?: unknown
  // Orca no longer keeps its own agy, so its kill switch has nothing to turn off.
  antigravityManagedAgyEnabled?: unknown
  // Antigravity usage is enabled by default via the standard status-bar toggle again.
  antigravityUsageEnabled?: unknown
  // Account order and auto-switching left Experimental; automaticAccountSwitching stays user-opted-in.
  experimentalAccountSwitching?: unknown
  // Skip on the first-bot card now turns Enable bots off; the old flag hid bots with that switch still on.
  botsOnboardingCardHidden?: unknown
  // Experimental terminal-pane attention highlight and its deprecation notice were removed.
  experimentalTerminalAttention?: unknown
  terminalAttentionDeprecationNotice?: unknown
  // Legacy Agents sidebar experiment and migration notice were removed.
  experimentalActivity?: unknown
  experimentalActivityDefaultedOffForAllUsers?: unknown
  agentsSidebarIntroShown?: unknown
  agentsSidebarMigratedFromExperimental?: unknown
  // Rust terminal host graduated out of Experimental and is now enabled by default.
  experimentalRustTerminalHost?: unknown
  experimentalThreadsView?: unknown
}
