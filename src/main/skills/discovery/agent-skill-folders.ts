import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { SkillProvider } from '../../../shared/skills/discovery/skills'

// Home folders these agents also read; they install into the canonical `~/.agents/skills` root.
export const HOME_SKILL_FOLDERS: readonly (readonly [AgentType, string, readonly string[]])[] = [
  ['gemini', 'Gemini CLI home', ['.gemini', 'skills']],
  ['droid', 'Droid home', ['.factory', 'skills']],
  ['pi', 'Pi home', ['.pi', 'agent', 'skills']],
  ['omp', 'OMP home', ['.omp', 'agent', 'skills']],
  ['qoder', 'Qoder home', ['.qoder', 'skills']],
  ['prime-agent', 'Prime Agent home', ['.prime', 'agent', 'skills']],
  ['copilot', 'Copilot home', ['.copilot', 'skills']]
]

// Project folders these agents also read; they install into the canonical `.agents/skills` root.
export const PROJECT_SKILL_FOLDERS: readonly (readonly [AgentType, string, SkillProvider[]])[] = [
  ['codex', '.codex', ['codex']],
  ['cursor', '.cursor', ['agent-skills']],
  ['droid', '.factory', ['agent-skills']],
  ['copilot', '.github', ['agent-skills']],
  ['qoder', '.qoder', ['agent-skills']],
  ['opencode', '.opencode', ['agent-skills']],
  ['prime-agent', '.prime/agent', ['agent-skills']],
  ['omp', '.omp', ['agent-skills']],
  ['dsh', '.dsh', ['agent-skills']],
  ['pi', '.pi', ['agent-skills']],
  ['qwen-code', '.qwen', ['agent-skills']]
]
