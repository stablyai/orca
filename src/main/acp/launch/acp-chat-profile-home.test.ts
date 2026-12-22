import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { acpProfileLaunchedAccountHome } from './acp-chat-profile-home'

it('records the Hermes profile home a chat runs on when it moves the stored home', async () => {
  const home = { variable: 'HERMES_HOME' as const, path: '/home/u/.hermes/profiles/sticky' }
  const work = '/home/u/.hermes/profiles/work'
  expect(
    await acpProfileLaunchedAccountHome('hermes', home, { profile: 'work' }, { HERMES_HOME: work })
  ).toEqual({ ...home, path: work })
  expect(
    await acpProfileLaunchedAccountHome(
      'hermes',
      home,
      { profile: 'work' },
      { HERMES_HOME: home.path }
    )
  ).toBeNull()
  expect(await acpProfileLaunchedAccountHome('hermes', home, {}, { HERMES_HOME: work })).toBeNull()
  expect(
    await acpProfileLaunchedAccountHome('omp', home, { profile: 'work' }, { HERMES_HOME: work })
  ).toBeNull()
})

it('records the sticky profile home for an explicit default Hermes profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-hermes-default-'))
  try {
    const sticky = join(root, 'profiles', 'sticky')
    await mkdir(sticky, { recursive: true })
    await writeFile(join(root, 'active_profile'), 'sticky\n')
    const rootHome = { variable: 'HERMES_HOME' as const, path: root }
    expect(
      await acpProfileLaunchedAccountHome(
        'hermes',
        rootHome,
        { profile: 'default' },
        { HERMES_HOME: root }
      )
    ).toEqual({ ...rootHome, path: sticky })
    expect(
      await acpProfileLaunchedAccountHome(
        'hermes',
        { ...rootHome, path: sticky },
        { profile: 'default' },
        { HERMES_HOME: root }
      )
    ).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
