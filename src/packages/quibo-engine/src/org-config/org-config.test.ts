import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadMergedConfig } from '.'

const dirs: string[] = []

async function layer(workflow: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'org-config-'))
  dirs.push(root)
  await mkdir(join(root, 'workflows'))
  await writeFile(join(root, 'workflows', 'feature.yaml'), workflow)
  return root
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('org config merge', () => {
  const org = `name: feature
steps:
  - { id: spec, role: specer }
  - { id: human-ok, role: owner, gate: true }
  - { id: build, role: worker }
`

  it('lets a personal layer add reviewers after the org gate', async () => {
    const personal = await layer(`name: feature
steps:
  - { id: spec, role: specer }
  - { id: human-ok, role: owner, gate: true }
  - { id: build, role: worker }
  - { id: security, role: reviewer }
`)
    const merged = await loadMergedConfig({ org: await layer(org), personal })
    expect(merged.workflows[0].steps.map((step) => step.id)).toEqual([
      'spec',
      'human-ok',
      'build',
      'security'
    ])
  })

  it.each([
    ['removes the gate step', '  - { id: build, role: worker }\n'],
    ['keeps the step but clears gate', '  - { id: human-ok, role: owner }\n']
  ])('rejects a personal layer that %s', async (_label, steps) => {
    const personal = await layer(`name: feature\nsteps:\n${steps}`)
    await expect(loadMergedConfig({ org: await layer(org), personal })).rejects.toThrow(
      /cannot drop the human-ok gate/
    )
  })
})
