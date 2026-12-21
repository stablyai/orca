import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  orgCheckout,
  readOrgConfig
} from '../../resources/plugins/launch/quibo.quibo-factory/worker/org-config.mjs'

let root

async function write(path, text) {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), text)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'org-config-panel-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('quibo-factory organisation config', () => {
  it('takes the org checkout from the library folders and ignores repo lines', () => {
    expect(orgCheckout('repo:web=/src/web\norg=/org/config\n')).toBe('/org/config')
    expect(orgCheckout('repo:web=/src/web')).toBeNull()
  })

  it('reads workflows, role packs, skills and agents from the org checkout', async () => {
    await write(
      'workflows/feature.yaml',
      'name: feature\nsteps:\n  - id: plan\n    role: architect\n    gate: true\n  - id: build\n    role: engineer\n'
    )
    await write('roles/engineer.yaml', 'role: engineer\nskills: [release]\nmodel: sonnet\n')
    await write(
      'skills/release/SKILL.md',
      '---\nname: Release\ndescription: Cut a release.\n---\nBody\n'
    )
    await write('agents/reviewer.md', '---\nname: Reviewer\ndescription: Reads diffs.\n---\nBody\n')

    const view = await readOrgConfig(root)

    expect(view.workflows).toEqual([
      {
        name: 'feature',
        steps: [
          { id: 'plan', role: 'architect', gate: true },
          { id: 'build', role: 'engineer', gate: false }
        ]
      }
    ])
    expect(view.rolePacks).toEqual([
      { role: 'engineer', skills: ['release'], tools: [], model: 'sonnet', environment: null }
    ])
    expect(view.skills.map((skill) => skill.path)).toEqual(['skills/release/SKILL.md'])
    expect(view.agents.map((agent) => agent.path)).toEqual(['agents/reviewer.md'])
  })

  it('rejects a workflow file that does not match the schema', async () => {
    await write('workflows/broken.yaml', 'name: broken\nsteps: []\n')

    await expect(readOrgConfig(root)).rejects.toThrow('broken.yaml')
  })

  it('treats a checkout with no org config folders as empty', async () => {
    const view = await readOrgConfig(root)

    expect(view).toMatchObject({
      configured: true,
      workflows: [],
      rolePacks: [],
      skills: [],
      agents: []
    })
  })
})
