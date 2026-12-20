import type { AgentCliUpdateAgent } from './agent-cli-update'

export const AGENT_CLI_RELEASE_NOTES_URLS: Record<AgentCliUpdateAgent, string> = {
  claude: 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md',
  codex: 'https://github.com/openai/codex/releases',
  grok: 'https://docs.grok.com/developers/release-notes',
  opencode: 'https://github.com/anomalyco/opencode/releases',
  opencode2: 'https://github.com/anomalyco/opencode/releases',
  omp: 'https://github.com/can1357/oh-my-pi/releases',
  copilot: 'https://github.com/github/copilot-cli/releases',
  kimi: 'https://github.com/MoonshotAI/kimi-code/releases',
  cursor: 'https://cursor.com/changelog',
  hermes: 'https://github.com/NousResearch/hermes-agent/releases',
  goose: 'https://github.com/aaif-goose/goose/releases',
  aug: 'https://www.augmentcode.com/changelog',
  kilo: 'https://github.com/Kilo-Org/kilocode/releases',
  'mimo-code': 'https://github.com/XiaomiMiMo/MiMo-Code/releases',
  'qwen-code': 'https://github.com/QwenLM/qwen-code/releases',
  devin: 'https://docs.devin.ai/release-notes/overview',
  codebuddy: 'https://cnb.cool/codebuddy/codebuddy-code/-/releases',
  antigravity: 'https://antigravity.google/docs/changelog/',
  dsh: 'https://github.com/deepseek-ai/deepseek-harness/releases'
}

export function agentCliReleaseNotesUrl(agent: AgentCliUpdateAgent): string {
  return AGENT_CLI_RELEASE_NOTES_URLS[agent]
}
