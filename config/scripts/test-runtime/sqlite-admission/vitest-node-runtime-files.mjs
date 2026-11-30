import { findSqliteRuntimeTests } from './vitest-sqlite-runtime-scan.mjs'

// SQLite publication, native bindings, worker IPC, socket liveness, and V8 retention use Node.
const NODE_RUNTIME_INCLUDE = [
  // The parse cache persists through node:sqlite.
  'src/main/ai-vault/parse-cache/session-parse-cache-persistence.test.ts',
  // The relay's backpressure rides on Node's fetch; Bun's fetch reads a body ahead of its reader.
  'src/main/bots/tool-relay/bot-tool-relay.test.ts',
  // The stand-in Relay cell pauses its sockets' TCP reads as the real cell does, which needs Node's net.
  'src/main/runtime/rpc/server/runtime-one-link-relay-fault.test.ts',
  'src/main/runtime/rpc/server/runtime-one-link-stream-lifecycle.test.ts',
  'src/main/runtime/rpc/server/runtime-one-link-relay-e2ee-fault.test.ts',
  // A failed write must surface as Node's async stream 'error', as on Electron main's stdio.
  'src/renderer/src/components/terminal-pane/pty-transport/input/pty-input-write-queue.test.ts',
  // Node ws honors options.agent (matching Electron main and orcad); Bun's built-in ws ignores agent.
  'src/shared/network/websocket/env-proxy-websocket-agent.test.ts',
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
  // The check:changed slot queue is node:sqlite, which Bun does not provide.
  'config/scripts/preflight/changed-checks/check-changed-slot.test.mjs',
  'config/scripts/preflight/changed-checks/check-changed-slot-recovery.test.mjs',
  'config/scripts/preflight/changed-checks/check-changed-slot-faults.test.mjs',
  'config/scripts/preflight/changed-checks/check-changed-slot-degraded.test.mjs',
  // Bun on macOS fails its read-only directory case with ENOTEMPTY; Node passes it.
  ...(process.platform === 'darwin'
    ? ['config/scripts/worktree-storage/reclaim-worktree-generated-files.test.mjs']
    : [])
]

/** `filters` limits the SQLite import scan to the tests a filtered CLI run can select. */
export function getNodeRuntimeInclude({ filters } = {}) {
  return [...NODE_RUNTIME_INCLUDE, ...findSqliteRuntimeTests({ filters })]
}
