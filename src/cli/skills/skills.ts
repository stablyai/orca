import type { CommandHandler } from '../dispatch/dispatch'
import { writeStdoutLine } from '../output/stdout-line'
import { loadCanonicalGuides } from './bundled-skill-guide-table'

export const SKILL_HANDLERS: Record<string, CommandHandler> = {
  'skills list': async ({ json }) => {
    // Canonical sorting keeps output stable across generated-registry changes.
    const topics = (await loadCanonicalGuides()).map((guide) => ({
      name: guide.name,
      description: guide.description.replace(/\s+/g, ' ').trim()
    }))
    writeStdoutLine(
      json
        ? JSON.stringify({ topics }, null, 2)
        : topics.map((topic) => `${topic.name}: ${topic.description}`).join('\n')
    )
  },
  'skills get': async (ctx) => {
    const { SKILL_GUIDE_GET_HANDLER } = await import('./skill-guide-get.js')
    await SKILL_GUIDE_GET_HANDLER['skills get'](ctx)
  },
  'skills install': async (ctx) => {
    const { createSkillMutationHandler } = await import('./bundled-skill-install-command.js')
    await createSkillMutationHandler('install')(ctx)
  },
  'skills update': async (ctx) => {
    const { createSkillMutationHandler } = await import('./bundled-skill-install-command.js')
    await createSkillMutationHandler('update')(ctx)
  }
}
