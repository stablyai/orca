import { describe, expect, it } from 'vitest'
import type { BundledSkillPlan } from '../../../../shared/skills/bundled/bundled-skill-plan'
import type {
  DiscoveredSkill,
  SkillDiscoverySource
} from '../../../../shared/skills/discovery/skills'
import { getOrchestrationSkillPlanAgentStatuses } from './orchestration-skill-coverage'

const AGENTS_HOME = '/home/u/.agents/skills'
const CLAUDE_HOME = '/home/u/.claude/skills'
const CODEX_HOME = '/home/u/.codex/skills'

const sources: SkillDiscoverySource[] = [
  {
    id: AGENTS_HOME,
    label: AGENTS_HOME,
    path: AGENTS_HOME,
    sourceKind: 'home',
    providers: [],
    owner: null,
    exists: true
  },
  {
    id: CLAUDE_HOME,
    label: CLAUDE_HOME,
    path: CLAUDE_HOME,
    sourceKind: 'home',
    providers: [],
    owner: 'claude',
    exists: true
  },
  {
    id: CODEX_HOME,
    label: CODEX_HOME,
    path: CODEX_HOME,
    sourceKind: 'home',
    providers: [],
    owner: 'codex',
    exists: true
  }
]

// Shared copy absent: the dry run plans to write it, and the Claude link to it is kept.
const plan: BundledSkillPlan = {
  scope: 'global',
  homeDirectory: '/home/u',
  planDigest: 'digest',
  skills: [
    {
      name: 'orchestration',
      digest: 'skill',
      ops: [
        {
          kind: 'write',
          path: `${AGENTS_HOME}/orchestration`,
          role: 'shared',
          agents: ['codex'],
          observed: { kind: 'absent' },
          content: 'files',
          cleanup: []
        },
        {
          kind: 'keep',
          path: `${CLAUDE_HOME}/orchestration`,
          role: 'agent',
          agents: ['claude'],
          observed: { kind: 'link', target: '../../.agents/skills/orchestration' },
          cleanup: []
        }
      ]
    }
  ]
}

function codexHomeSkill(): DiscoveredSkill {
  return {
    id: 'codex-orchestration',
    name: 'orchestration',
    description: null,
    providers: ['codex'],
    sourceKind: 'home',
    sourceLabel: 'Codex home',
    rootPath: CODEX_HOME,
    rootPaths: [CODEX_HOME],
    directoryPath: `${CODEX_HOME}/orchestration`,
    skillFilePath: `${CODEX_HOME}/orchestration/SKILL.md`,
    installed: true,
    updatedAt: null
  }
}

describe('getOrchestrationSkillPlanAgentStatuses', () => {
  it('counts a skill the agent already reads from its own home, and not a link to a missing shared copy', () => {
    const statuses = getOrchestrationSkillPlanAgentStatuses(plan, [codexHomeSkill()], sources)
    expect(Object.fromEntries(statuses.map((status) => [status.agent, status.installed]))).toEqual({
      claude: false,
      codex: true
    })
  })
})
