import { PLUGIN_SKILLS_SINCE } from '../../../shared/plugins/contributions/plugin-skill-contribution'
import {
  COMMON_FILES,
  manifest,
  readme,
  type PluginTemplate,
  type PluginTemplateInput
} from './plugin-template-files'

const SKILL_MD = `---
name: release-notes
description: Draft release notes from the commits since the last tag. Use when the user asks for release notes or a changelog entry.
---

# Release notes

1. Find the last tag with \`git describe --tags --abbrev=0\`.
2. List the commits since it with \`git log <tag>..HEAD --oneline\`.
3. Group them into Added, Changed and Fixed, one short line each, and leave out merge commits.
`

export function skill(input: PluginTemplateInput): PluginTemplate {
  return {
    description: 'Agent skill installed for the agents Orca launches (asks for approval)',
    files: {
      'orca-plugin.json': manifest(
        input,
        'An agent skill that drafts release notes.',
        { execution: 'declarative', contributes: { skills: [{ path: 'skills' }] } },
        `>=${PLUGIN_SKILLS_SINCE}`
      ),
      'skills/release-notes/SKILL.md': SKILL_MD,
      'README.md': readme(
        input,
        'An Orca plugin that gives the agents Orca launches a skill. Edit `skills/release-notes/SKILL.md`; keep its `name` equal to the folder name. Orca installs it as `release-notes` while the plugin is enabled, and never replaces a skill of that name you installed yourself.'
      ),
      ...COMMON_FILES
    }
  }
}
