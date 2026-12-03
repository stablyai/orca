// The CLI loads these paths after electron-vite replaces out/main.
export const CLI_MAIN_ENTRY_NAMES = [
  'worker-threads/worker-thread-entry-path',
  'worker-threads/worker-thread-spawn',
  // The CLI-emitted environment store worker entry installs the send ledger from here.
  'worker-threads/worker-send-ledger',
  'agent-hooks/installation/managed-agent-hook-controls',
  'gitlab/projects/project-ref-parser',
  'orca-profiles/profile-index-store',
  'claude-accounts/runtime-auth/keychain',
  // The CLI checks a relocated runtime socket dir before it sends the auth token.
  'daemon/endpoint/publication/daemon-socket-endpoint-path',
  'skills/bundled-skill-install/bundled-skill-local-host',
  'skills/bundled-skill-install/bundled-skill-installation',
  'filesystem/macos-tree-clone',
  'orcad/instance-lock/orcad-stale-lock-reclaim',
  'orcad/profile-state/orcad-host-identity-reset',
  'managed-server/orcad-serve-update-runtime',
  'plugins/artifacts/plugin-artifact-validation',
  'plugins/artifacts/plugin-content-hash',
  'plugins/artifacts/plugin-host-call-validation',
  'plugins/catalog/plugin-catalog-release-entry',
  // `orca vm env doctor` runs its checks in the CLI process.
  'environment-doctor/environment-doctor',
  'environment-doctor/environment-doctor-host',
  'persistence/profile-state/access/profile-state-access',
  'persistence/profile-state/offline-access/profile-state-active-location',
  'persistence/profile-state/database/profile-state-storage-classification',
  'persistence/profile-state/offline-access/profile-state-offline-settings',
  'persistence/profile-state/backup/profile-state-backup-path',
  'persistence/profile-state/recovery/profile-state-database-recovery',
  'persistence/profile-state/documents/profile-state-domain-reader',
  'persistence/profile-state/recovery/profile-state-recovery-command',
  'persistence/profile-state/legacy-json/profile-state-export-path',
  'persistence/profile-state/legacy-json/profile-state-recovery',
  'startup/network-compatibility/http1-compatibility-marker',
  // The CLI's own app environment, so main-process hook removers can resolve profile paths.
  'backend/node-service-environment',
  // `orca mcp connect` gets the MCP SDK (a devDependency) bundled in; the packaged CLI can't resolve it.
  'mcp-servers/agent-files/mcp-connect-bridge',
  // The CLI dials a paired Runtime through the proxy its environment names.
  'browser/network/execution-routes/browser-network-proxy-settings-source',
  'browser/network/tunnels/browser-network-connected-socket',
  'browser/network/tunnels/browser-network-tunnel-proxy-connect',
  'browser/network/tunnels/browser-network-tunnel-proxy-selection',
  'browser/network/tunnels/execution-route-socket-duplex',
  'network/electron-default-proxy-session'
] as const
