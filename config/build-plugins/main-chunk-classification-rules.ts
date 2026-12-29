// Tiny pre-whenReady leaf helpers stay isolated from the controller/menu backend-ready chunk.
export const PRE_READY_LEAF_ROOT_SUFFIXES = [
  '/src/main/wsl/host-lifecycle/wsl-host-early-wake.ts',
  '/src/main/startup/diagnostics/event-loop-stall-probe.ts'
] as const

export const BACKEND_CORE_STARTUP_ROOT_SUFFIXES = [
  '/src/main/backend/backend-runtime-host.ts',
  '/src/main/ipc/pty/register-headless-runtime.ts',
  '/src/main/server/serve-pairing-readiness.ts',
  '/src/main/wsl/host-lifecycle/orca-serve-profile-marker.ts',
  '/src/main/persistence/moving-wsl-projects/startup/wsl-move-startup.ts',
  '/src/main/runtime/agent-session/records/agent-session-record-store.ts',
  '/src/main/zcode/structured/catalog/zcode-model-catalog-probe.ts',
  '/src/main/github/pr-watch/pr-watch-service.ts',
  '/src/main/ipc/linear/register-handlers.ts',
  '/src/main/ipc/jira/register-handlers.ts',
  '/src/main/ipc/jira/issue-summary-generation.ts',
  '/src/main/ipc/worktrees/listing/register-host-catalog-handlers.ts',
  '/src/main/orcad/diagnostics/orcad-terminal-census.ts',
  // WSL move registration shares this leaf with workspace creation.
  '/src/main/workspaces/creation/reserved-worktree-path.ts',
  // The first background workspace overview refresh also runs on an idle desktop.
  '/src/main/runtime/workspaces/process-listing/runtime-worktree-agent-sources.ts',
  '/src/main/runtime/workspaces/process-listing/runtime-worktree-ps-unverifiable-terminals.ts',
  '/src/main/runtime/workspaces/process-listing/runtime-worktree-agent-row-waits.ts'
] as const

// Opening a restored chat checks the branch, workspace hooks and orchestration state.
export const BACKEND_FIRST_CHAT_ROOT_SUFFIXES = [
  '/src/main/github/client/lookup/branch-lookup-resolution.ts',
  '/src/main/runtime/rpc/methods/orchestration/orchestration.ts',
  '/src/main/runtime/rpc/orchestration/compatibility/orchestration-legacy-compatibility.ts',
  '/src/main/ipc/hooks/register-worktree-hook-inspection-handler.ts',
  '/src/main/ipc/hooks/register-worktree-hook-file-handlers.ts'
] as const

export const BACKEND_READY_BOOT_ROOT_SUFFIXES = [
  '/src/main/startup/main-process-ready-backend.ts',
  '/src/main/window/tcc-prompt-notice-handlers.ts',
  '/src/main/ipc/lazy-speech-handlers.ts',
  '/src/main/ipc/dashboard/dashboard-popout.ts',
  // Profile listing and the pending bot link check run on every restored window.
  '/src/main/orca-profiles/profile-ui-scope.ts',
  '/src/main/bots/access/bot-team-policy.ts',
  '/src/main/runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile.ts',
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
  '/src/main/runtime/rpc/methods/structured-sessions/structured-agent-session.ts'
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
  '/src/main/backend-desktop/backend-hosted-browser.ts',
  '/src/main/backend-desktop/backend-hosted-ssh-route.ts',
  '/src/main/runtime/browser/',
  '/src/main/ipc/browser/',
  '/src/main/ipc/runtime-environments/browser-hosting/',
  '/src/main/runtime/environments/browser-hosting/',
  '/src/main/ipc/doc-preview-grant-ipc.ts'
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

export const BACKEND_BROWSER_ROOT_SUFFIXES = [
  '/src/main/startup/browser-hub-startup.ts',
  '/src/main/core-desktop/browser-automation-rpc.ts',
  '/src/main/backend-desktop/backend-hosted-ssh-route.ts',
  '/src/main/browser/hub/browser-hub.ts',
  '/src/main/browser/extensions/register-browser-extension-namespaces.ts',
  '/src/main/browser/routing/partitions/browser-route-partition-storage-runtime.ts',
  '/src/main/browser/cookies/sign-in-import/browser-sign-in-import-offers.ts',
  '/src/main/browser-passwords/browser-password-guest-service.ts',
  '/src/main/browser/cookies/session-restore/browser-session-cookie-save-now.ts',
  '/src/main/browser/cookies/staging/browser-session-cookie-staging.ts',
  '/src/main/ipc/browser/browser-extensions.ts',
  '/src/main/browser/extensions/browser-extension-startup.ts',
  '/src/main/browser/cookies/session-restore/browser-session-cookie-restore.ts',
  '/src/main/browser/extensions/profile-sessions/browser-extension-page-readiness.ts',
  '/src/main/browser/extensions/web-store/browser-extension-webstore-bridge-host.ts',
  '/src/main/ipc/browser/browser-session-profile-ipc.ts',
  '/src/main/ipc/browser/browser-passwords-core-ipc.ts',
  '/src/main/ipc/browser/browser-passwords-entry-ipc.ts',
  '/src/main/ipc/browser/browser-grab-ipc.ts',
  '/src/main/ipc/browser/browser-dictation-ipc.ts',
  '/src/main/ipc/browser/browser-extension-context-menu.ts',
  '/src/main/browser/sessions/profiles/browser-profile-owned-stores.ts',
  '/src/main/browser/sessions/profiles/browser-session-profile-retirement.ts'
] as const

export const BACKEND_BROWSER_HOST_ROOT_SUFFIXES = [
  '/src/main/browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime.ts',
  '/src/main/backend-desktop/backend-hosted-browser.ts'
] as const

export const BACKEND_BROWSER_COMMAND_ROOT_SUFFIXES = [
  '/src/main/ipc/doc-preview-grant-ipc.ts',
  '/src/main/browser/document-preview/doc-preview-visual.ts',
  '/src/main/browser/cookies/refresh/browser-cookie-import-record.ts',
  '/src/main/browser/cookies/refresh/browser-cookie-refresh-targets.ts',
  '/src/main/browser/cookies/session-restore/browser-session-cookie-clear.ts',
  '/src/main/ipc/browser/browser-passwords-import-ipc.ts',
  '/src/main/browser/document-preview/doc-preview-file-reader.ts',
  '/src/main/browser/document-preview/doc-preview-ranged-read.ts',
  '/src/main/browser/desktop-browser-bridge/desktop-browser-bridge-executor.ts',
  '/src/main/browser/desktop-browser-bridge/desktop-browser-bridge-renderer-scope.ts',
  '/src/main/browser/desktop-browser-bridge/remote-cli-driven-workspaces.ts',
  '/src/main/backend-desktop/backend-browser-command-host.ts',
  '/src/main/browser/agent-browser/agent-browser-bridge.ts',
  '/src/main/runtime/browser/commands/browser-commands.ts',
  '/src/main/browser/extensions/browser-extension-commands.ts',
  '/src/main/browser/sessions/profiles/browser-managed-session-profiles.ts'
] as const

// Keep everyday links, file pickers, notifications and menus independent of the less frequent tools.
export const BACKEND_ACTION_ROOT_SUFFIXES = [
  '/src/main/ipc/notifications/native-notification-delivery.ts',
  '/src/main/ipc/notifications/notification-permission-ipc.ts',
  '/src/main/ipc/notifications/notification-sound-ipc.ts',
  '/src/main/ipc/runtime-client/backend-account-url.ts',
  '/src/main/ipc/shell/shell.ts',
  '/src/main/notifications/notification-chat-facts.ts',
  '/src/main/notifications/notification-delivery-service.ts',
  '/src/main/window/clipboard/clipboard-text-publisher.ts',
  '/src/main/window/desktop-integration/system-fonts.ts',
  '/src/main/window/editing/editable-context-menu-popup.ts',
  '/src/main/window/editing/editable-context-menu.ts'
] as const

export const BACKEND_TOOL_ROOT_SUFFIXES = [
  '/src/main/browser/client-hosts/lifecycle/paired-runtime-browser-client-host-viewers.ts',
  '/src/main/browser/document-preview/doc-preview-guest-policy.ts',
  '/src/main/browser/document-preview/doc-preview-network-block-notice.ts',
  '/src/main/browser/extensions/installation/browser-extension-install-store.ts',
  '/src/main/computer/macos-permissions/macos-computer-use-permissions.ts',
  '/src/main/connector-avatars/connector-avatar-protocol.ts',
  '/src/main/daemon/permissions/daemon-folder-access-reset.ts',
  '/src/main/hang-watchdog/renderer-hang-capture.ts',
  '/src/main/host/desktop-cookie-limits.ts',
  '/src/main/host/electron-speech-services.ts',
  '/src/main/ipc/browser/browser-server-download-copy-ipc.ts',
  '/src/main/ipc/computer-use-permissions.ts',
  '/src/main/ipc/custom-app-icon.ts',
  '/src/main/ipc/developer-permissions/developer-permissions.ts',
  '/src/main/ipc/diagnostics.ts',
  '/src/main/ipc/export.ts',
  '/src/main/ipc/feedback/feedback.ts',
  '/src/main/ipc/filesystem/downloads/filesystem-download-handlers.ts',
  '/src/main/ipc/filesystem/downloads/filesystem-download-promotion.ts',
  '/src/main/ipc/frame-window-state.ts',
  '/src/main/ipc/google-setup.ts',
  '/src/main/ipc/mobile.ts',
  '/src/main/ipc/oauth-loopback-relay.ts',
  '/src/main/ipc/orca-uninstall-desktop.ts',
  '/src/main/ipc/pets/pet-window-ipc.ts',
  '/src/main/ipc/pets/pet.ts',
  '/src/main/ipc/ports/localhost-worktree-labels.ts',
  '/src/main/ipc/settings/settings-import-handlers.ts',
  '/src/main/ipc/slack-hand-off.ts',
  '/src/main/ipc/speech.ts',
  '/src/main/ipc/terminal-views/terminal-render-desync-evidence.ts',
  '/src/main/ipc/ui-jira-filters-ipc.ts',
  '/src/main/ipc/workspace-space/workspace-space-window.ts',
  '/src/main/local-builds/local-build-feed-server.ts',
  '/src/main/macos-update-requirement/macos-upgrade-support.ts',
  '/src/main/media/backend-media-preview-reader.ts',
  '/src/main/memory/collector.ts',
  '/src/main/perf-notices/perf-notice-signals.ts',
  '/src/main/startup/quit/quit-and-stop-all-sessions-prompt.ts',
  '/src/main/window/capture/native-chat-frame-capture.ts',
  '/src/main/window/clipboard/clipboard-ipc-handlers.ts',
  '/src/main/window/renderer-recovery/renderer-input-stall-recovery.ts',
  '/src/main/wsl/filesystem/wsl-drive-unc-mounts.ts'
] as const

export const BACKEND_AFTER_PAINT_ROOT_SUFFIXES = [
  '/src/main/startup/backend-browser-bridge.ts',
  '/src/main/backend-desktop/backend-hosted-bridge.ts',
  // Updater setup runs after first paint, even when no check is due.
  '/src/main/updater/updater-service.ts',
  '/src/main/updater/lifecycle/electron-updater-proxy-session.ts',
  '/src/main/updater/releases/updater-emergency-policy.ts',
  '/src/main/updater/releases/updater-release-policy.ts',
  '/src/main/keybindings/keybindings-broadcast.ts',
  '/src/main/ipc/keybindings.ts',
  '/src/main/crash-reporting/capture/gpu-crash-diagnostics.ts',
  '/src/main/crash-reporting/process-exits/process-gone-recorder.ts',
  // Clipboard cleanup runs on its own timer even when no clipboard IPC is called.
  '/src/main/window/clipboard/clipboard-remote-file-copy.ts',
  '/src/main/ipc/cli.ts',
  '/src/main/ipc/crash-reporting/crash-reporting.ts',
  '/src/main/perf-notices/hidden-browser-pages.ts'
] as const

// Post-first-paint startup maintenance, recovery, and push helpers stay isolated from heavy lazy domains.
export const DESKTOP_DEFERRED_STARTUP_ROOT_SUFFIXES = [
  ...BACKEND_AFTER_PAINT_ROOT_SUFFIXES,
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
  '/src/main/computer/macos-permissions/macos-permission-status-leftover-reap.ts',
  '/src/main/cli/appimage/appimage-copy-pre-extraction.ts',
  '/src/main/runtime/push/desktop-push-service.ts',
  '/src/main/runtime/mobile-cloud-relay/desktop-relay-service.ts',
  '/src/main/notifications/execution-host-push-coverage.ts',
  '/src/main/star-nag/service.ts',
  '/src/main/plugins/installation/plugin-git-temp-sweep.ts',
  '/src/main/ipc/skills/skills.ts',
  '/src/main/workspaces/removal/worktree-trash.ts',
  // Boot agentSession RPCs and on-demand workspace cleanup share it; in either lazy chunk the other would load both.
  '/src/main/native-chat/chat-files/chat-file-cleanup.ts',
  '/src/main/claude/theme-sync/claude-code-theme-sync-schedule.ts',
  '/src/main/opencode/status-hooks/opencode-status-plugin-startup-refresh.ts',
  '/src/main/orcad/artifact-slots/orcad-artifact-cache-retention.ts',
  '/src/main/codex/history/index/codex-state-db-backfill-recovery.ts',
  '/src/main/codex/configuration/homes/codex-home-paths.ts',
  '/src/main/mcp-servers/agent-files/mcp-agent-file-sync.ts',
  '/src/main/theme/external-palette-watcher.ts',
  // Desktop maintenance and worker recovery.
  '/src/main/agent-hooks/installation/managed-agent-hook-controls.ts',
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
  '/src/main/ipc/filesystem/downloads/filesystem-download-promotion.ts',
  '/src/main/ipc/mobile.ts',
  '/src/main/ipc/preflight/preflight.ts',
  '/src/main/linear/accounts/linear-account-client.ts',
  '/src/main/jira/client.ts',
  '/src/main/ipc/pty/ipc/pty-management.ts',
  '/src/main/ipc/ephemeral-vm/ephemeral-vm.ts',
  '/src/main/ipc/rate-limits.ts',
  '/src/main/ipc/onboarding.ts',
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
  // Helpers lazy-bots shares with workspace and remote; inside it they would load every bot module.
  '/src/shared/concurrency/coalescing-keyed-runner.ts',
  // Chat status lines the Google setup cards share with lazy-bots and orchestration-db cards.
  '/src/main/bots/chats/bot-chat-status-line.ts',
  // Google Docs and Telegram share this pattern. PR refresh must not pull in bots through it.
  '/src/shared/markdown/markdown-glob-stars.ts',
  // PR file contents and the plugin catalog share this; PR files must not load plugin startup through it.
  '/src/main/git/objects/git-blob-sha1.ts',
  // Boot agentSession.availability, preflight RPCs and plugin workspace names; inside
  // packed-backend-lazy-orchestration-db they would load the database graph on every profile.
  '/src/main/runtime/agent-session/launch/structured-agent-availability.ts',
  '/src/main/runtime/rpc/methods/preflight/preflight.ts',
  '/src/shared/worktree/naming/worktree-name-suggestion.ts'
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
