import { expect, it } from 'vitest'
import type { BundledSkillOp } from '../../../../shared/skills/bundled/bundled-skill-plan'
import { keptSkillReadableNow } from './orchestration-skill-coverage'

const plannedShared = (path: string): BundledSkillOp => ({
  kind: 'write',
  path,
  role: 'shared',
  agents: ['codex'],
  observed: { kind: 'absent' },
  content: 'files',
  cleanup: []
})
const keptLink = (path: string, target: string): BundledSkillOp => ({
  kind: 'keep',
  path,
  role: 'agent',
  agents: ['claude'],
  observed: { kind: 'link', target },
  cleanup: []
})

it.each([
  ['/home/u', '../../.agents/skills/orchestration', false],
  ['/home/u', '/home/u/.agents/skills/orchestration', false],
  ['/home/u', '/opt/skill-manager/orchestration', true],
  ['C:\\Users\\u', '..\\..\\.agents\\skills\\orchestration', false],
  ['C:\\Users\\u', 'D:\\skill-manager\\orchestration', true]
])('in %s, a kept link to %s reads before the shared copy exists: %s', (home, target, readable) => {
  const separator = home.includes('\\') ? '\\' : '/'
  const skillPath = (folder: string): string =>
    [home, folder, 'skills', 'orchestration'].join(separator)
  expect(
    keptSkillReadableNow(
      keptLink(skillPath('.claude'), target),
      plannedShared(skillPath('.agents'))
    )
  ).toBe(readable)
})
