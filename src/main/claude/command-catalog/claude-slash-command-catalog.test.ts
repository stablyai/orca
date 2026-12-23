import { expect, it } from 'vitest'
import { ClaudeSlashCommandCatalog } from './claude-slash-command-catalog'

it('keeps a skill under its descriptor name once the stream names it by folder', () => {
  const catalog = new ClaudeSlashCommandCatalog(undefined, {
    commands: [{ name: 'ship-it', description: 'Ship the build', aliases: ['deploy-prod'] }]
  })
  const skills = ['deploy-prod']
  catalog.observe({ type: 'system', subtype: 'init', slash_commands: skills, skills })
  expect(catalog.commands).toEqual([
    { name: 'ship-it', kind: 'skill', description: 'Ship the build' }
  ])
})
