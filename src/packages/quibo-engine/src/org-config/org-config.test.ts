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
  await mkdir(join(root, 'roles'))
  for (const role of ['owner', 'specer', 'worker', 'reviewer']) {
    await writeFile(join(root, 'roles', `${role}.yaml`), `role: ${role}\n`)
  }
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

  const flow = (...steps: string[]) => `name: feature\nsteps:\n${steps.join('')}`
  const spec = '  - { id: spec, kind: agent, role: specer }\n'
  const ok = '  - { id: ok, kind: person }\n'
  const build = '  - { id: build, role: worker }\n'
  const review = '  - { id: review, role: reviewer }\n'
  const merge = '  - { id: merge, kind: person, role: owner }\n'
  const owned = flow(spec, ok, build, merge)

  it.each([
    ['drops a person step', [spec, build, merge], /cannot drop the person step ok/],
    [
      'makes it an agent step',
      [spec, '  - { id: ok, role: worker, gate: true }\n', build, merge],
      /cannot turn the person step ok into an agent step/
    ],
    ['moves work ahead of it', [spec, build, ok, merge], /cannot move build ahead of .* ok/],
    ['approves work before it is done', [spec, ok, merge, build], /merge ahead of build/]
  ])('rejects a layer that %s', async (_label, steps, message) => {
    const personal = await layer(flow(...steps))
    await expect(loadMergedConfig({ org: await layer(owned), personal })).rejects.toThrow(message)
  })

  it('lets a layer add a reviewer between person steps', async () => {
    const personal = await layer(flow(spec, ok, build, review, merge))
    const merged = await loadMergedConfig({ org: await layer(owned), personal })
    expect(merged.workflows[0].steps.map((step) => step.id)).toEqual([
      'spec',
      'ok',
      'build',
      'review',
      'merge'
    ])
  })

  const check = '  - { id: ci, kind: check, returnsTo: spec }\n'
  const merged = '  - { id: merge, kind: person, passesOn: merge }\n'
  const deploy = '  - { id: deploy, kind: person, requires: merge }\n'

  it.each([
    ['drops a check', [spec, build, merged, deploy], /cannot drop the check step ci/],
    ['moves work behind a check', [spec, check, build, merged, deploy], /ci ahead of build/],
    [
      'lets the owner pass the merge step',
      [spec, build, check, merge],
      /drop|change whether merge/
    ],
    [
      'no longer waits for the merge before the deploy',
      [spec, build, check, merged, '  - { id: deploy, kind: person }\n'],
      /change whether deploy/
    ]
  ])('rejects a layer that %s', async (_label, steps, message) => {
    const org = await layer(flow(spec, build, check, merged, deploy))
    const personal = await layer(flow(...steps))
    await expect(loadMergedConfig({ org, personal })).rejects.toThrow(message)
  })

  it('rejects a layer that drops the reviewer of a check', async () => {
    const bot = check.replace(' }', ', reviewer: { login: reviewbot, ask: "@reviewbot review" } }')
    const org = await layer(flow(spec, bot))
    const personal = await layer(flow(spec, check))
    await expect(loadMergedConfig({ org, personal })).rejects.toThrow(/change the reviewer of ci/)
  })

  it('rejects a merge step that would let a merge skip an approval', async () => {
    const org = await layer(flow(spec, ok, build))
    const personal = await layer(flow(spec, ok, build, merged))
    await expect(loadMergedConfig({ org, personal })).rejects.toThrow(/after the approval ok/)
  })

  it.each([
    ['a deploy with no merge before it', [deploy, spec]],
    ['a check with a role', [spec, '  - { id: ci, kind: check, role: worker }\n']],
    [
      'an agent that passes on the merge',
      ['  - { id: a, kind: agent, role: worker, passesOn: merge }\n']
    ]
  ])('refuses %s', async (_label, steps) => {
    await expect(loadMergedConfig({ org: await layer(flow(...steps)) })).rejects.toThrow()
  })
})
