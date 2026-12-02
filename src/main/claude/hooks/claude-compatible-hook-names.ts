// The agents that take Claude Code's settings.json hooks: their config folder and hook script name.
export type ClaudeCompatibleConfigDirName =
  | '.claude'
  | '.openclaude'
  | '.qoder'
  | '.qoder-cn'
  | '.qwen'
  | '.codebuddy'
  | '.killi'

export type ClaudeCompatibleHookScriptBaseName =
  | 'claude-hook'
  | 'openclaude-hook'
  | 'qoder-hook'
  | 'qoder-cn-hook'
  | 'qwen-code-hook'
  | 'codebuddy-hook'
  | 'killi-hook'
