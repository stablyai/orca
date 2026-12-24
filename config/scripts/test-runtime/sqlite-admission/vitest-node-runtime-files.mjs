import { findSqliteRuntimeTests } from './vitest-sqlite-runtime-scan.mjs'

// SQLite publication, native bindings, worker IPC, socket liveness, and V8 retention use Node.
const NODE_RUNTIME_INCLUDE = [
  // Exercise Electron/Node's history reader, snapshot errors and streamed directory iterator.
  'src/main/mistral-vibe-analytics/native-reading-recovery.test.ts',
  'src/main/mistral-vibe-analytics/session-readings.performance.test.ts',
  'src/main/mistral-vibe-analytics/session-source-enumeration.performance.test.ts',
  'src/main/mistral-vibe/vibe-history-snapshot.test.ts',
  'src/main/mistral-vibe/vibe-history-worker-owner.test.ts',
  // Oxlint's RuleTester requires Node's native AST transfer.
  'config/oxlint-plugins/host-env-bootstrap-guard.test.mjs',
  // Counts Node filesystem calls through live ESM builtins, matching Electron main.
  'src/shared/agent-hook-listener/claude-session-continuation.performance.test.ts',
  'src/main/codex/history/bridges/codex-session-bridge.performance.test.ts',
  // The parse cache persists through node:sqlite.
  'src/main/ai-vault/parse-cache/session-parse-cache-persistence.test.ts',
  // The relay's backpressure rides on Node's fetch; Bun's fetch reads a body ahead of its reader.
  'src/main/bots/tool-relay/bot-tool-relay.test.ts',
  // Electron main's undici Request ties its signal to the caller's by WeakRef; Bun's reuses it.
  'src/main/bots/tool-relay/bot-tool-relay-upstream.test.ts',
  // Its Windows held-file case needs Node's no-sharing open, which Bun ignores.
  'src/main/filesystem/open-file-check.test.ts',
  // The stand-in Relay cell pauses its sockets' TCP reads as the real cell does, which needs Node's net.
  'src/main/runtime/rpc/server/runtime-one-link-relay-fault.test.ts',
  'src/main/runtime/rpc/server/runtime-one-link-stream-lifecycle.test.ts',
  'src/main/runtime/rpc/server/runtime-one-link-relay-e2ee-fault.test.ts',
  // Forks the plugin host entry over Node's advanced-serialization IPC, as Electron main does.
  'src/main/plugins/workers/plugin-host-entry.test.ts',
  // A failed write must surface as Node's async stream 'error', as on Electron main's stdio.
  'src/renderer/src/components/terminal-pane/pty-transport/input/pty-input-write-queue.test.ts',
  // Stubs Node's tcp_wrap binding to fail a dial at once; Bun has no process.binding('tcp_wrap').
  'src/main/host/pinned-address-fetch.test.ts',
  // Node ws honors options.agent (matching Electron main and orcad); Bun's built-in ws ignores agent.
  'src/shared/network/websocket/env-proxy-websocket-agent.test.ts',
  // Node https.request honors custom Agent.createConnection and tls.setDefaultCACertificates (matching orcad); Bun's does not.
  'src/main/network/node-env-proxy-fetch.test.ts',
  'src/main/network/node-env-proxy-fetch.performance.test.ts',
  // Electron main's spawn finds a bare name in the cwd through an empty PATH entry; Bun's skips it.
  'src/main/agent-launch/preflight/agent-cli-version-probe.test.ts',
  // Exercises the packaged Node transport and a blocked Node fs stream close.
  'src/main/managed-server/install/orcad-local-host-transport.test.ts',
  'src/main/managed-server/install/orcad-local-install.test.ts',
  'src/main/managed-server/install/orcad-local-install-reservation.test.ts',
  'src/cli/**/*.test.ts',
  'src/main/persistence/**/*.test.ts',
  'src/main/persistence*.test.ts',
  'src/main/sqlite/**/*.test.ts',
  'src/main/orca-profiles/**/*.test.ts',
  'src/main/managed-data-accounts/**/*.test.ts',
  'src/**/*.node-pty.test.ts',
  'src/**/node-pty-*.test.ts',
  'src/**/*.live-shell.test.ts',
  'src/**/*real-pty*.test.ts',
  'src/**/*-native.test.ts',
  // Paused source-control views assert WeakRef release under V8's exposed GC.
  'src/renderer/src/components/right-sidebar/source-control/panel/worktree-scope.test.tsx',
  'src/**/*retention*.test.ts',
  'src/**/*lifetime*.test.ts',
  'src/**/*memory*.test.ts',
  'src/**/*allocation*.test.ts',
  'src/**/*expiry*.test.ts',
  'src/main/git/worktrees/removal/worktree-removal-real-git.test.ts',
  'src/main/foreign-sqlite-readers/**/*.test.ts',
  'src/main/browser/*cookie*.test.ts',
  'src/main/browser/cookies/*cookie*.test.ts',
  'src/main/browser/cookies/client-route/*cookie*.test.ts',
  'src/main/browser/cookies/chromium/chromium-cookie-snapshot.test.ts',
  'src/shared/workspace-session/workspace-session-salvage.test.ts',
  'src/main/native-chat/paste-files/native-chat-paste-files.test.ts',
  'src/main/native-chat/agent-session-journal/**/*.test.ts',
  'src/main/runtime/rpc/methods/structured-sessions/attachments/structured-agent-session-visual.test.ts',
  // Bun on macOS fails its read-only directory case with ENOTEMPTY; Node passes it.
  ...(process.platform === 'darwin'
    ? ['config/scripts/worktree-storage/reclaim-worktree-generated-files.test.mjs']
    : []),
  // Bun on Windows turns `file:////host/share` into `\host\share`; Electron main's Node rejects it.
  ...(process.platform === 'win32'
    ? ['src/main/ipc/filesystem/access/local-file-access-resolution-network-path.test.ts']
    : [])
]

/** `filters` limits the SQLite import scan to the tests a filtered CLI run can select. */
export function getNodeRuntimeInclude({ filters } = {}) {
  return [...NODE_RUNTIME_INCLUDE, ...findSqliteRuntimeTests({ filters })]
}
