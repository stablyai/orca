import {
  DESKTOP_BROWSER_MODULE_PATHS,
  RENDERER_RECOVERY_ROOT_SUFFIXES,
  WSL_STARTUP_ROOT_SUFFIXES
} from './main-chunk-classification-rules'

export const PACKED_LAZY_CHUNK_PREFIX = 'main-lazy-'
export const PACKED_BACKEND_LAZY_CHUNK_PREFIX = 'packed-backend-lazy-'

const REPLY_SCAN = /\/src\/shared\/terminal\/protocol\/queries\/terminal-reply-query-scan\.ts$/
const TERMINAL_RPC =
  /\/src\/main\/runtime\/(?:rpc\/methods\/terminal\/terminal|terminal\/query\/runtime-terminal-list)\.ts$/
const CHAT_STARTUP = /\/src\/main\/runtime\/agent-session\/installation\//
const PASSWORD_VAULT_CHUNK = `${PACKED_LAZY_CHUNK_PREFIX}password-vault`
const PASSWORD_VAULT_HELPERS =
  /\/src\/(?:main\/browser-passwords\/browser-password-(?:reauth|settings-source|vault-directory|vault-file)|main\/agent-secrets\/agent-secret-approval|shared\/browser\/passwords\/browser-password-agent-access)\.ts$/

export const MAIN_LAZY_DOMAIN_RULES: readonly { chunk: string; pattern: RegExp }[] = [
  { chunk: `${PACKED_LAZY_CHUNK_PREFIX}pdf`, pattern: /\/node_modules\/pdfjs-dist\// },
  // Above agents, which also uses it: saving a GitHub description must not load every agent module.
  { chunk: `${PACKED_LAZY_CHUNK_PREFIX}text-diff`, pattern: /\/node_modules\/diff\// },
  // SSH replay and the terminal RPCs both use this scanner. Neither should load the other.
  { chunk: `${PACKED_LAZY_CHUNK_PREFIX}terminal-queries`, pattern: REPLY_SCAN },
  // Keep both roots together so terminal.list never loads misc through the second import.
  { chunk: `${PACKED_LAZY_CHUNK_PREFIX}terminal-rpc`, pattern: TERMINAL_RPC },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}agents`,
    pattern:
      /\/src\/(?:main|shared)\/(?:native-chat|acp|claude|claude-accounts|codex|codex-accounts|antigravity|copilot|cursor|droid|grok|hermes|opencode|pi|agent-session|agent-accounts|agent-hooks|agent-launch|agent-status)\/|\/src\/main\/window\/capture\/native-chat-frame-capture\.ts$/
  },
  {
    // Keep cloud startup’s shared bots separate from the on-demand bot deep link.
    // Automation IPC loads on first use; inside the workspace chunk it would load every bot module.
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}bots`,
    pattern:
      /\/src\/(?:main|shared)\/(?:bots(?!\/shared-)|automations|orchestration|runtime\/orchestration|lark|telegram|external-conversations|connector-cloud)\/|\/src\/main\/ipc\/automations\.ts$/
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}integrations`,
    pattern:
      /\/src\/(?:main|shared)\/(?:linear|jira|github|gitlab|google|slack|mcp-servers|connectors)\//
  },
  {
    // Above agent-secrets and browser: saved-login vault helpers both use. Here the first tab
    // loads them without API key code, and a key check loads them without the browser hub.
    chunk: PASSWORD_VAULT_CHUNK,
    pattern: PASSWORD_VAULT_HELPERS
  },
  {
    // Above browser: the vault helpers these import land here, so a key check never loads the browser hub.
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}agent-secrets`,
    pattern: /\/src\/(?:main|shared)\/(?:agent-secrets|api-keys)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}media-preview`,
    pattern: /\/src\/main\/media\/backend-media-preview-reader\.ts$/
  },
  {
    // Above browser, which would own the shared file: a link's first hover card must not load the browser and agents.
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}link-preview`,
    pattern: /\/src\/(?:main\/(?:runtime\/rpc\/methods\/)?|shared\/browser\/)link-preview[./]/
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}browser`,
    pattern:
      /\/src\/(?:main|shared)\/(?:browser|computer|emulator)\/(?!extensions\/declarative-net-request\/)/
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}browser-dnr`,
    pattern: /\/src\/main\/browser\/extensions\/declarative-net-request\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}plugins`,
    pattern:
      /\/src\/(?:main|shared)\/(?:plugins|skills|startup\/plugin-startup|ipc\/(?:plugins|skills|skill-delete)|rpc-contract\/(?:plugins|skills)|runtime\/integrations\/skill|runtime\/rpc\/methods\/(?:plugins|skills))\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}dictation-words`,
    pattern: /\/src\/shared\/speech\/dictation\/dictation-english-words\.ts$/
  },
  {
    // About 1 MB of tables, loaded only by Traditional Chinese dictation.
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}dictation-chinese`,
    pattern: /\/node_modules\/opencc-js\//
  },
  {
    // The renderer's idle update check reaches only these; inside misc it would load every lazy domain.
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}agent-cli-update`,
    pattern:
      /\/src\/main\/(?:agent-cli-update\/|runtime\/rpc\/methods\/host-management\/agent-cli-)/
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}vault-usage`,
    pattern: /\/src\/(?:main|shared)\/(?:ai-vault|ai-vault-search|usage|speech|rate-limits)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}remote`,
    pattern:
      /\/src\/(?:main|shared)\/(?:ssh|wsl|orcad|managed-server|remote-runtime|mobile|ports|serve)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}workspace`,
    pattern:
      /\/src\/(?:main|shared)\/(?:ipc(?!\/wsl\/)|runtime\/environments|git|filesystem|workspaces|worktree|worktrees|source-control|repos|projects)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}wsl-ipc`,
    pattern: /\/src\/main\/ipc\/wsl\//
  },
  // Opening the saved chat journal should leave unrelated methods in misc.
  { chunk: `${PACKED_LAZY_CHUNK_PREFIX}chat-startup`, pattern: CHAT_STARTUP }
]

export const PACKED_BACKEND_LAZY_DOMAIN_CHUNKS: readonly string[] = MAIN_LAZY_DOMAIN_RULES.map(
  (rule) =>
    `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}${rule.chunk.slice(PACKED_LAZY_CHUNK_PREFIX.length)}`
)

export function normalizeModulePath(id: string): string {
  return id.replaceAll('\\', '/')
}

export function classifyMainLazyChunk(id: string): string {
  const normalized = normalizeModulePath(id)
  if (RENDERER_RECOVERY_ROOT_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) {
    return `${PACKED_LAZY_CHUNK_PREFIX}renderer-recovery`
  }
  // Ahead of the desktop browser paths, which also hold these.
  if (PASSWORD_VAULT_HELPERS.test(normalized)) {
    return PASSWORD_VAULT_CHUNK
  }
  if (DESKTOP_BROWSER_MODULE_PATHS.some((path) => normalized.includes(path))) {
    return `${PACKED_LAZY_CHUNK_PREFIX}browser`
  }
  // Desktop frame streams belong with their IPC handlers, independently of the backend grouping.
  if (normalized.includes('/src/main/emulator/')) {
    return `${PACKED_LAZY_CHUNK_PREFIX}workspace`
  }
  // Windows host and automatic move recovery run independently of drive conversion requests.
  if (
    /\/src\/main\/ipc\/wsl\/(?!wsl-drive-)/.test(normalized) ||
    WSL_STARTUP_ROOT_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  ) {
    return `${PACKED_LAZY_CHUNK_PREFIX}wsl-startup`
  }
  // The scheduled history migration would otherwise share main-lazy-agents and load every lazy domain.
  if (normalized.includes('/src/main/codex/history/backfill/')) {
    return `${PACKED_LAZY_CHUNK_PREFIX}codex-session-backfill`
  }
  for (const rule of MAIN_LAZY_DOMAIN_RULES) {
    if (rule.pattern.test(normalized)) {
      return rule.chunk
    }
  }
  return `${PACKED_LAZY_CHUNK_PREFIX}misc`
}

export function classifyPackedBackendLazyChunk(id: string): string {
  const normalized = normalizeModulePath(id)
  // Move recovery already needs the remote migration coordinators.
  if (normalized.includes('/src/main/persistence/moving-wsl-projects/')) {
    return `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}remote`
  }
  // MCP hosting shares its SDK transport with agent MCP skills; in integrations it makes GitHub PR refresh load agents.
  if (/\/src\/(?:main|shared)\/mcp-servers\//.test(normalized)) {
    return `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}agents`
  }
  // Worker output reads need only the provider transcript decoders; in bots they would also load every bot module.
  if (normalized.includes('/src/main/runtime/orchestration/workers/transcripts/')) {
    return `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}agents`
  }
  for (const rule of MAIN_LAZY_DOMAIN_RULES) {
    if (rule.pattern.test(normalized)) {
      return `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}${rule.chunk.slice(PACKED_LAZY_CHUNK_PREFIX.length)}`
    }
  }
  return `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}misc`
}
