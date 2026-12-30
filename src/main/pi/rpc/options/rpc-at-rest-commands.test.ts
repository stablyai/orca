import { describe, expect, it } from 'vitest'
import { piProbeSkillDirs, resolvePiProbeSkillDirs } from './pi-probe-skill-dirs'

const linked = (projects: readonly string[], root: string | null) => ({
  root: root ? { skillsRoot: root, pluginDir: root, linksOut: true as const } : null,
  projects: projects.map((name) => ({ name, repoPath: `/repo/${name}`, skills: [] })),
  codeWork: 'workers' as const
})

describe('piProbeSkillDirs', () => {
  it('passes the bot own skills and linked root to the probe launch', () => {
    const dirs = piProbeSkillDirs({
      ownSkills: ['/bots/one/skills/alpha'],
      linked: linked(['repo'], '/bots/one/linked-skills')
    })
    expect(dirs).toEqual(['/bots/one/skills/alpha', '/bots/one/linked-skills'])
  })

  it('keeps each bot to its own directory and omits an empty linked root', () => {
    expect(
      piProbeSkillDirs({ ownSkills: ['/bots/two/skills/beta'], linked: linked([], null) })
    ).toEqual(['/bots/two/skills/beta'])
  })
})

describe('resolvePiProbeSkillDirs', () => {
  it('rejects when the scan signal aborts while a skill resolver is pending', async () => {
    const controller = new AbortController()
    const pending = new Promise<string[]>(() => {})
    const result = resolvePiProbeSkillDirs({
      resolveOwnSkills: () => pending,
      signal: controller.signal
    })
    controller.abort(new Error('scan cancelled'))
    await expect(result).rejects.toThrow('scan cancelled')
  })
})
