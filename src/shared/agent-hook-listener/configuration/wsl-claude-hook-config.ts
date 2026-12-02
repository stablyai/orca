export const WSL_CLAUDE_HOOK_FILES = {
  claude: ['.claude', 'claude-hook'],
  openclaude: ['.openclaude', 'openclaude-hook'],
  qoder: ['.qoder', 'qoder-hook'],
  'qoder-cn': ['.qoder-cn', 'qoder-cn-hook'],
  'qwen-code': ['.qwen', 'qwen-code-hook'],
  codebuddy: ['.codebuddy', 'codebuddy-hook']
} as const

export type WslClaudeHookAgent = keyof typeof WSL_CLAUDE_HOOK_FILES

export function isWslClaudeHookAgent(agent: unknown): agent is WslClaudeHookAgent {
  return typeof agent === 'string' && Object.hasOwn(WSL_CLAUDE_HOOK_FILES, agent)
}
