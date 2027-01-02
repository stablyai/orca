// A skill scan as a teammate gets it: where the folders are on the owner's computer stays there.
import { basename } from 'node:path'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

type SkillScan = RpcResultByMethod['bots.skillProjects.scan']

export function skillScanWithoutPaths({ projects, own }: SkillScan): SkillScan {
  // `folder` tells two skills of one name apart, which their place in the list does too.
  const named = <Skill extends { folder: string }>(skills: readonly Skill[], list: string) =>
    skills.map((skill, index) => ({ ...skill, folder: `${list}-${index}` }))
  return {
    projects: projects.map((project) => ({
      ...project,
      skillsDir: project.skillsDir && basename(project.skillsDir)
    })),
    ...(own
      ? {
          own: {
            ...own,
            skillsDir: basename(own.skillsDir),
            skills: named(own.skills, 'own'),
            agentOnly: named(own.agentOnly, 'agent')
          }
        }
      : {})
  }
}
