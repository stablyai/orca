import { lstat, mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  NAME,
  makeSkillHome,
  previewAndInstall,
  removeSkillHomes,
  serviceInput
} from './testing/bundled-skill-home'

afterEach(removeSkillHomes)

it('creates the GJC workspace destination when the user explicitly selects gajae-code', async () => {
  const home = await makeSkillHome()
  const workspace = join(home.root, 'fresh-workspace')
  await mkdir(workspace, { recursive: true })
  await previewAndInstall(
    serviceInput(home, {
      workspaceDirectory: workspace,
      agents: ['gajae-code'],
      explicitAgents: ['gajae-code']
    })
  )
  const destination = join(workspace, '.gjc', 'skills', NAME)
  const target = join(workspace, '.agents', 'skills', NAME)
  expect((await lstat(destination)).isSymbolicLink()).toBe(true)
  expect(await realpath(destination)).toBe(await realpath(target))
})
