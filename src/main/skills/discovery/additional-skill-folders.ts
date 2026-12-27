import type { posix } from 'node:path'
import type { SkillProvider } from '#shared/skills/discovery/skills'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { polytokenHostProfile } from '../../agent-hooks/installation/agent-home-login-shell'
import { polytokenSkillRoot } from '../providers/skill-provider-runtime-roots'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'

// Home folders these agents also read; they install into the canonical `~/.agents/skills` root.
export const HOME_SKILL_FOLDERS: readonly (readonly [AgentType, string, readonly string[]])[] = [
  ['gemini', 'Gemini CLI home', ['.gemini', 'skills']],
  ['droid', 'Droid home', ['.factory', 'skills']],
  ['pi', 'Pi home', ['.pi', 'agent', 'skills']],
  ['omp', 'OMP home', ['.omp', 'agent', 'skills']],
  ['qoder', 'Qoder home', ['.qoder', 'skills']],
  ['prime-agent', 'Prime Agent home', ['.prime', 'agent', 'skills']],
  ['copilot', 'Copilot home', ['.copilot', 'skills']],
  ['dsh', 'DSH home', ['.dsh', 'skills']]
]

// Project folders these agents also read; they install into the canonical `.agents/skills` root.
export const PROJECT_SKILL_FOLDERS: readonly (readonly [AgentType, string, SkillProvider[]])[] = [
  ['codex', '.codex', ['codex']],
  ['cursor', '.cursor', ['agent-skills']],
  ['droid', '.factory', ['agent-skills']],
  ['copilot', '.github', ['agent-skills']],
  ['qoder', '.qoder', ['agent-skills']],
  ['opencode', '.opencode', ['agent-skills']],
  ['polytoken', '.polytoken', ['agent-skills']],
  ['prime-agent', '.prime/agent', ['agent-skills']],
  ['pi', '.pi', ['agent-skills']],
  ['omp', '.omp', ['agent-skills']],
  ['dsh', '.dsh', ['agent-skills']],
  ['qwen-code', '.qwen', ['agent-skills']]
]

export function polytokenHomeSkillRoot(
  home: string,
  overrides: SkillProviderRootOverrides,
  guest?: Pick<typeof posix, 'join'>
) {
  return 'polytoken' in overrides
    ? overrides.polytoken
    : guest
      ? guest.join(home, '.config', 'polytoken', 'skills')
      : polytokenSkillRoot(polytokenHostProfile(), undefined, home)
}
