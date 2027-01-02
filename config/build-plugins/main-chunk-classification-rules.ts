// Tiny pre-whenReady leaf helpers stay isolated from the controller/menu backend-ready chunk.
export const PRE_READY_LEAF_ROOT_SUFFIXES = [
  '/src/main/wsl/host-lifecycle/connecting/wsl-host-early-wake.ts',
  '/src/main/startup/diagnostics/event-loop-stall-probe.ts'
] as const

export const BACKEND_READY_BOOT_ROOT_SUFFIXES = [
  '/src/main/startup/main-process-ready-backend.ts',
  '/src/main/startup/main-window/main-window-controller.ts',
  '/src/main/startup/main-window/main-process-i18n-menu.ts',
  '/src/main/core-desktop/desktop-core-startup-failure.ts',
  '/src/main/system/system-boot.ts',
  '/src/main/wsl/discovery/wsl-installation.ts',
  '/src/main/shell-environment/hydrate-shell-path.ts',
  '/src/main/startup/linux-runtime/linux-realtime-scheduling-guard.ts',
  '/src/main/updater/lifecycle/serve-supervisor-install-park.ts'
] as const

export const RENDERER_RECOVERY_ROOT_SUFFIXES = [
  '/src/main/window/renderer-recovery/renderer-recovery-reload-watchdog.ts',
  '/src/main/window/renderer-recovery/renderer-recovery-reload-policy.ts'
] as const

// The renderer's first agentSession RPCs; packed-backend-lazy-misc would also load every lazy domain.
export const PACKED_BACKEND_AGENT_SESSION_CHUNK = 'packed-backend-lazy-agent-session'
export const AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES = [
  '/src/main/runtime/rpc/methods/structured-sessions/catalog/structured-agent-session-agents.ts',
  '/src/main/runtime/rpc/methods/structured-sessions/structured-agent-session.ts',
  '/src/main/native-chat/agent-model-catalog/agent-model-catalog-persistence.ts',
  '/src/main/native-chat/agent-model-catalog/agent-model-catalog-service.ts',
  '/src/main/zcode/structured/catalog/zcode-model-catalog-probe.ts'
] as const

// The database class and the services an existing database starts at boot; inside
// packed-backend-lazy-bots they would also load every bot, agent and connector module.
export const PACKED_BACKEND_ORCHESTRATION_DB_CHUNK = 'packed-backend-lazy-orchestration-db'
export const ORCHESTRATION_DB_ROOT_SUFFIXES = [
  '/src/main/runtime/orchestration/db/orchestration-db.ts',
  '/src/main/runtime/orchestration/federation/runtime-orchestration-federation.ts',
  '/src/main/runtime/orchestration/federation/peer-mail/peer-mail-relay.ts',
  '/src/main/runtime/orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-runner.ts',
  '/src/main/runtime/orchestration/terminal-authority/release/stopped-worker-terminal-release.ts'
] as const

// Profiles with a Git project start the cleanup runner after first paint; it loads on first use otherwise.
export const PACKED_BACKEND_WORKSPACE_CLEANUP_CHUNK = 'packed-backend-lazy-workspace-cleanup'
export const WORKSPACE_CLEANUP_RUNNER_ROOT_SUFFIXES = [
  '/src/main/workspaces/cleanup/workspace-cleanup-runner-startup.ts'
] as const

// @xterm/headless and the emulators built on it load with the first terminal; in node-daemon they would also load its relay code.
export const TERMINAL_EMULATION_CHUNK = 'node-daemon-emulation'
export const TERMINAL_EMULATION_ROOT_SUFFIXES = [
  '/src/main/daemon/emulation/headless-emulator-entry.ts'
] as const

// Desktop IPC and commands that statically use the hub, outside the browser directory.
export const DESKTOP_BROWSER_MODULE_PATHS = [
  '/src/main/browser-passwords/',
  '/src/main/backend-desktop/backend-hosted-ssh-route.ts',
  '/src/main/runtime/browser/',
  '/src/main/ipc/browser/',
  '/src/main/ipc/runtime-environments/browser-hosting/',
  '/src/main/runtime/environments/browser-hosting/',
  '/src/main/ipc/doc-preview-grant-ipc.ts',
  // Only document preview uses the image loader in the desktop process.
  '/src/shared/native-chat/visuals/native-chat-visual-image-loading.ts'
] as const

export const WSL_STARTUP_ROOT_SUFFIXES = [
  '/src/main/cli/wsl/wsl-cli-registration-reconciliation.ts',
  '/src/main/persistence/moving-wsl-projects/startup/wsl-move-main-startup.ts',
  '/src/main/telemetry/wsl-usage-reporter.ts',
  // A restored WSL editor starts its watcher before any workspace command.
  '/src/main/ipc/filesystem/watchers/filesystem-watcher-wsl.ts',
  '/src/main/ipc/filesystem/watchers/filesystem-watcher-wsl-root-stat-retry.ts',
  '/src/main/ipc/filesystem/watchers/wsl-watcher-process-exit.ts',
  '/src/main/ipc/filesystem/watchers/wsl-watcher-spawn.ts'
] as const

export const DESKTOP_BOOT_ROOT_SUFFIXES = [
  '/src/main/startup/main-process-ready-foundation.ts',
  '/src/main/startup/main-process-ready-runtime.ts',
  '/src/main/startup/runtime-startup/main-process-runtime-launch.ts',
  '/src/main/startup/main-window/main-process-i18n-menu.ts',
  '/src/main/startup/main-window/main-window-controller.ts',
  '/src/main/startup/main-window/main-window-core-services.ts',
  '/src/main/core-desktop/desktop-core-shutdown.ts',
  '/src/main/runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile.ts',
  '/src/main/runtime/rpc/methods/plugins/plugin-list-rpc.ts'
] as const

// Post-first-paint startup maintenance, recovery, and push helpers stay isolated from heavy lazy domains.
export const DESKTOP_DEFERRED_STARTUP_ROOT_SUFFIXES = [
  // Diagnostics and restart hooks can run without ever opening a browser.
  '/src/main/crash-reporting/capture/gpu-crash-diagnostics.ts',
  '/src/main/crash-reporting/process-exits/process-gone-recorder.ts',
  '/src/main/crash-reporting/minidumps/minidump-file-source.ts',
  '/src/main/crash-reporting/minidumps/minidump-crash-signature.ts',
  '/src/main/providers/accounts/agent-auth-restart-preservation.ts',
  '/src/main/core-desktop/update-restart-preservation.ts',
  '/src/main/startup/profile-startup/dev-education-suppression.ts',
  '/src/main/startup/quit/installed-bundle-replaced-prompt.ts',
  '/src/main/startup/pty-startup/legacy-worker-renderer-recovery.ts',
  '/src/main/runtime/terminal/adoption/unshown-live-terminal-placement.ts',
  '/src/main/shell-environment/windows-shell-path-hydration.ts',
  '/src/main/shell-environment/windows-desktop-shell-path-startup.ts',
  '/src/main/startup/windows-install-permissions/windows-install-dir-acl-recovery.ts',
  '/src/main/startup/serve-launch/serve-options.ts',
  '/src/main/updater/windows-bridge-onehop/config.ts',
  '/src/main/startup/wsl-startup/wsl-cli-reconciliation-startup-barrier.ts',
  '/src/main/host/serve-keychain-guard.ts',
  '/src/main/window/clipboard/clipboard-remote-file-copy.ts',
  '/src/main/window/clipboard/clipboard-ipc-handlers.ts',
  '/src/main/computer/macos-permissions/macos-permission-status-leftover-reap.ts',
  // Permission status is read at startup; in the browser chunk it pulls in agents and integrations.
  '/src/main/computer/macos-permissions/macos-computer-use-permission-status.ts',
  '/src/main/computer/macos-permissions/macos-computer-use-permission-status-gate.ts',
  '/src/main/ipc/computer-use-permissions.ts',
  '/src/main/cli/appimage/appimage-copy-pre-extraction.ts',
  '/src/main/runtime/push/desktop-push-service.ts',
  '/src/main/runtime/mobile-cloud-relay/desktop-relay-service.ts',
  '/src/main/notifications/execution-host-push-coverage.ts',
  '/src/main/notifications/notification-delivery-service.ts',
  '/src/main/notifications/notification-chat-facts.ts',
  '/src/main/ipc/notifications/native-notification-delivery.ts',
  '/src/main/ipc/notifications/notification-authorization-status.ts',
  '/src/main/ipc/notifications/notification-permission-probe.ts',
  '/src/main/star-nag/service.ts',
  '/src/main/star-nag/secondary-run-recorder.ts',
  '/src/main/hang-watchdog/previous-native-hang-telemetry.ts',
  '/src/main/hang-watchdog/unrecovered-stall-report.ts',
  '/src/main/crash-reporting/reports/windows-abrupt-exit.ts',
  '/src/main/window/desktop-integration/system-fonts.ts',
  '/src/main/macos-update-requirement/macos-upgrade-support.ts',
  '/src/main/plugins/installation/plugin-git-temp-sweep.ts',
  '/src/main/ipc/skills/skills.ts',
  '/src/main/workspaces/removal/worktree-trash.ts',
  // Boot agentSession RPCs and on-demand workspace cleanup share it; in either lazy chunk the other would load both.
  '/src/main/native-chat/chat-files/chat-file-cleanup.ts',
  '/src/main/claude/theme-sync/claude-code-theme-sync-schedule.ts',
  '/src/main/opencode/status-hooks/opencode-status-plugin-startup-refresh.ts',
  '/src/main/orcad/artifact-slots/orcad-artifact-cache-retention.ts',
  '/src/main/codex/history/index/codex-state-db-backfill-recovery.ts',
  '/src/main/codex/history/backfill/codex-session-backfill.ts',
  '/src/main/codex/history/index/codex-session-index-heal.ts',
  '/src/main/codex/configuration/homes/codex-home-paths.ts',
  '/src/main/mcp-servers/agent-files/mcp-agent-file-sync.ts',
  '/src/main/theme/external-palette-watcher.ts',
  // Desktop maintenance and worker recovery.
  '/src/main/agent-hooks/installation/managed-agent-hook-controls.ts',
  '/src/main/agent-hooks/installation/local-agent-hook-footprint.ts',
  '/src/main/agent-hooks/installation/agent-hook-settings-transition.ts',
  '/src/shared/browser/automation/orca-browser-cli-commands.ts',
  '/src/main/agent-cli-update/agent-cli-auto-update.ts',
  '/src/main/agent-acp/acp-text-task-homes-at-launch.ts',
  '/src/main/memory/hydrate-local-pty-registry.ts',
  '/src/main/pty/history/history-gc-worktree-ids.ts',
  '/src/main/workspaces/catalog/repo-git-remote-identity-enrichment.ts',
  '/src/main/workspaces/catalog/repo-git-username-enrichment.ts',
  '/src/main/runtime/repositories/runtime-repository-fork-backfill.ts',
  '/src/main/runtime/agent-session/lifecycle/pr-watch-workspace-sources.ts',
  '/src/main/runtime/rpc/methods/host-management/managed-runtime-install.ts',
  // The new-tab menu's shell checks on Windows; packed-backend-lazy-misc would also load every lazy domain.
  '/src/main/runtime/rpc/methods/host-management/host-capabilities.ts',
  // Stats & usage settings; the same reason.
  '/src/main/runtime/rpc/methods/host-management/stats.ts',
  // Initial renderer requests, including the empty workspace.
  '/src/main/ipc/browser/desktop-browser-bridge-wiring.ts',
  // Shared with Windows move recovery before there is a browser client host.
  '/src/main/browser/client-hosts/leases/paired-runtime-browser-authority-identity.ts',
  // Plugin guests and filesystem downloads share these helpers with the on-demand browser.
  '/src/main/browser/guest-lifecycle/input/shortcuts/browser-guest-shortcut-forwarding.ts',
  '/src/main/window/editing/editable-context-menu.ts',
  '/src/main/window/editing/editable-context-menu-popup.ts',
  '/src/main/filesystem/downloads/filesystem-download-promotion.ts',
  '/src/main/ipc/mobile.ts',
  '/src/main/ipc/preflight/preflight.ts',
  '/src/main/linear/accounts/linear-account-client.ts',
  '/src/main/jira/client.ts',
  '/src/main/ipc/pty/ipc/pty-management.ts',
  '/src/main/ipc/ephemeral-vm/ephemeral-vm.ts',
  '/src/main/ipc/crash-reporting/crash-reporting.ts',
  '/src/main/ipc/rate-limits.ts',
  '/src/main/ipc/keybindings.ts',
  '/src/main/ipc/onboarding.ts',
  '/src/main/ipc/cli.ts',
  '/src/main/ipc/source-control/github-account-handlers.ts',
  '/src/main/ipc/worktrees/metadata/register-worktree-metadata-handlers.ts',
  '/src/main/ipc/memory.ts',
  '/src/main/avatar-generation/avatar-generation-ipc.ts',
  '/src/main/runtime/integrations/skill/runtime-bundled-skill-install.ts',
  '/src/main/runtime/rpc/methods/bots/roster/bots-list.ts',
  '/src/main/runtime/rpc/methods/bots/groups/bot-groups.ts',
  '/src/main/runtime/rpc/methods/bots/access/bots-access.ts',
  '/src/main/runtime/rpc/methods/mcp-servers/mcp-stale-sessions.ts',
  // MCP connections and WSL uploads read these; inside packed-backend-lazy-bots they would load every bot module.
  '/src/main/bots/access/bot-of-caller.ts',
  '/src/main/archive/ustar-entry-header.ts',
  // A new profile opens the home folder and a terminal.
  '/src/main/ipc/filesystem/watchers/filesystem-watcher-local-subscription.ts',
  '/src/main/ipc/filesystem/reads/filesystem-read-handlers.ts',
  '/src/main/ipc/ports/workspace-ports.ts',
  '/src/main/ipc/accounts/codex-accounts.ts',
  '/src/main/ipc/worktrees/listing/folder-repo-git-upgrade.ts',
  '/src/main/runtime/rpc/methods/session-tabs/session-tabs.ts',
  '/src/main/runtime/rpc/methods/session-tabs/session-tab-open-file-method.ts',
  // A populated profile checks repo hooks, git status/ignores, and PR status on boot.
  '/src/main/ipc/hooks/register-worktree-hook-check-handler.ts',
  '/src/main/ipc/filesystem/source-control/filesystem-git-status-handlers.ts',
  '/src/main/ipc/source-control/hosted-review-for-branch.ts',
  '/src/main/gitlab/projects/gitlab-project-slug.ts',
  // Updater setup runs after first paint, even when no check is due.
  '/src/main/updater/updater-service.ts',
  '/src/main/updater/lifecycle/electron-updater-proxy-session.ts',
  '/src/main/updater/releases/updater-emergency-policy.ts',
  '/src/main/updater/releases/updater-release-policy.ts',
  // Helpers lazy-bots shares with workspace and remote; inside it they would load every bot module.
  '/src/shared/concurrency/coalescing-keyed-runner.ts',
  // Chat status lines the Google setup cards share with lazy-bots and orchestration-db cards.
  '/src/main/bots/chats/bot-chat-status-line.ts',
  // Google Docs and Telegram share this pattern. PR refresh must not pull in bots through it.
  '/src/shared/markdown/markdown-glob-stars.ts',
  // Gmail drafts and paired-server replies share this. PR refresh must not pull in the orchestration database through it.
  '/src/shared/remote-runtime/paired-request-budget.ts',
  // PR file contents and the plugin catalog share this; PR files must not load plugin startup through it.
  '/src/main/git/objects/git-blob-sha1.ts',
  // Boot agentSession.availability, preflight RPCs and plugin workspace names; inside
  // packed-backend-lazy-orchestration-db they would load the database graph on every profile.
  '/src/main/runtime/agent-session/launch/structured-agent-availability.ts',
  '/src/main/runtime/rpc/methods/preflight/preflight.ts',
  '/src/shared/worktree/naming/worktree-name-suggestion.ts',
  // Pure filename deconfliction shared by workspace imports and emulator/browser downloads.
  '/src/shared/file-import/import-copy-name.ts',
  '/src/shared/file-names/bounded-filename-suffix.ts',
  // Lightweight workspace provenance helpers shared by worktree RPCs and automations.
  '/src/main/automations/ownership/workspace-provenance.ts',
  // Shared by terminal.subscribe and agentSession.subscribe; in agent-session it pulls 340 KB into terminal-rpc.
  '/src/main/telemetry/mobile-client-telemetry.ts',
  // Shared by Codex delegated prompts and browser; in browser-shared it pulls 218 KB into lazy-agents.
  '/src/shared/text/html-entities.ts',
  // Shared by chat visual validation and browser document preview; in browser-shared it pulls 218 KB into lazy-agents.
  '/src/shared/native-chat/visuals/native-chat-visual-image-source.ts'
] as const

// Core plugin startup + base IPC stay isolated from marketplace/skills/capture/misc lazy domains.
export const PLUGIN_STARTUP_ROOT_SUFFIXES = [
  '/src/main/startup/plugin-startup/desktop-plugin-startup.ts',
  '/src/main/startup/plugin-startup/main-process-plugins.ts',
  '/src/main/ipc/plugins/plugins.ts'
] as const

// The delayed catalog seed and update check run even without installed plugins.
export const PLUGIN_CATALOG_ROOT_SUFFIXES = [
  '/src/main/plugins/catalog/plugin-marketplace-service.ts',
  '/src/main/plugins/catalog/plugin-marketplace-installer.ts',
  '/src/main/plugins/catalog/plugin-marketplace-fetch.ts',
  '/src/main/plugins/catalog/plugin-auto-updater.ts',
  '/src/main/plugins/catalog/plugin-release-first-seen-store.ts',
  '/src/main/plugins/catalog/plugin-update-review-notices.ts'
] as const

// Catalog/marketplace/management modules that must stay out of both startup/boot and plugin-startup closures.
export const FORBIDDEN_PLUGIN_CATALOG_MODULE_SUFFIXES = [
  ...PLUGIN_CATALOG_ROOT_SUFFIXES,
  '/src/main/plugins/catalog/required-team-plugin-installation.ts',
  '/src/main/ipc/plugins/plugin-marketplaces.ts',
  '/src/main/ipc/plugins/plugin-management-ipc.ts',
  '/src/main/ipc/plugins/plugin-frame-entry-ipc.ts'
] as const

// Deferred plugin runtime and catalog modules that must never enter synchronous entry, boot, or misc closures.
export const FORBIDDEN_DEFERRED_PLUGIN_MODULE_SUFFIXES = [
  ...PLUGIN_STARTUP_ROOT_SUFFIXES,
  '/src/main/plugins/plugin-service.ts',
  '/src/main/plugins/discovery/plugin-client-list.ts',
  '/src/main/plugins/discovery/plugin-discovery.ts',
  '/src/main/plugins/runtime/plugin-runtime-binding.ts',
  '/src/main/plugins/runtime/plugin-runtime-rpc.ts',
  '/src/main/plugins/catalog/plugin-kill-list-service.ts',
  '/src/main/plugins/catalog/plugin-install-stats-service.ts',
  '/src/main/startup/plugin-startup/main-process-plugin-rpc.ts',
  '/src/main/startup/plugin-startup/register-plugin-image-protocol.ts',
  '/src/main/startup/plugin-startup/lazy-plugin-image-handler.ts',
  '/src/main/startup/plugin-startup/bind-plugin-runtime-events.ts',
  '/src/main/startup/plugin-startup/team-plugin-policy-reconciliation.ts',
  '/src/main/runtime/rpc/methods/plugins/plugins.ts',
  '/src/main/runtime/rpc/methods/plugins/plugin-install-methods.ts',
  ...FORBIDDEN_PLUGIN_CATALOG_MODULE_SUFFIXES
] as const

const BACKEND_READY_BOOT_ROOT_SET = new Set<string>(BACKEND_READY_BOOT_ROOT_SUFFIXES)

// Desktop-core boot modules that must stay out of backend-owned ready boot.
export const FORBIDDEN_BACKEND_READY_DESKTOP_CORE_MODULE_SUFFIXES = [
  ...DESKTOP_BOOT_ROOT_SUFFIXES.filter((suffix) => !BACKEND_READY_BOOT_ROOT_SET.has(suffix)),
  '/src/main/core-desktop/desktop-core-composition.ts',
  '/src/main/runtime/orca-runtime.ts',
  '/src/main/persistence/loading-store/store.ts'
] as const

// Controller, menu, backend-ready, desktop-core, and desktop-boot modules that pre-ready leaf helpers must never reach.
export const FORBIDDEN_PRE_READY_MODULE_SUFFIXES = [
  '/src/main/startup/main-process-ready-backend.ts',
  '/src/main/startup/main-window/main-window-controller.ts',
  '/src/main/startup/main-window/main-process-i18n-menu.ts',
  '/src/main/core-desktop/desktop-core-composition.ts',
  ...DESKTOP_BOOT_ROOT_SUFFIXES,
  ...FORBIDDEN_BACKEND_READY_DESKTOP_CORE_MODULE_SUFFIXES
] as const
