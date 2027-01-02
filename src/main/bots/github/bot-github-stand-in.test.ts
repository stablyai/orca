// Whose name a bot's commit carries: a mistake here publishes the computer's user name.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareBotGitHubStandIn } from './bot-github-stand-in'

const APP = { login: 'orca-bots[bot]', userId: '349' }
const APP_AUTHOR = 'orca-bots[bot] <349+orca-bots[bot]@users.noreply.github.com>'
const gitNamesItsSystemSettings = () =>
  spawnSync('git', ['var', 'GIT_CONFIG_SYSTEM'], {
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '0' }
  }).status === 0
const MAYA = '[user]\n\tname = Maya\n\temail = maya@example.com\n'

describe.skipIf(process.platform === 'win32')("the name on a bot's commit", () => {
  let home: string
  let repo: string
  let env: Record<string, string>

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'bot-git-name-'))
    repo = join(home, 'repo')
    await writeFile(join(home, 'system'), '')
    env = {
      HOME: home,
      PATH: process.env.PATH ?? '',
      GIT_CONFIG_SYSTEM: join(home, 'system'),
      // The test setup turns system settings off.
      GIT_CONFIG_NOSYSTEM: '0'
    }
    execFileSync('git', ['init', '-q', repo], { env })
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  async function author(appUser: typeof APP | null = APP): Promise<string> {
    const gained = await prepareBotGitHubStandIn(join(home, 'orca'), env, appUser)
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, env: { ...env, ...gained }, stdio: 'pipe' })
    git('commit', '-q', '--allow-empty', '-m', 'x')
    return git('log', '-1', '--format=%an <%ae>').toString().trim()
  }

  it("is the app's where nobody has set one", async ({ skip }) => {
    // Older ones refuse instead, as below.
    skip(!gitNamesItsSystemSettings(), 'needs Git 2.41')
    expect(await author()).toBe(APP_AUTHOR)
  })

  it.each([
    ['the repository', 'repo/.git/config'],
    ['the person', '.gitconfig'],
    ['the computer', 'system']
  ])('is the one %s has set', async (_, file) => {
    await writeFile(join(home, file), MAYA, { flag: 'a' })
    expect(await author()).toBe('Maya <maya@example.com>')
  })

  it("is never the computer's user name: Git refuses where the app's can't be given", async () => {
    await expect(author(null)).rejects.toThrow('auto-detection is disabled')
    // A Git before 2.41 can't name its system settings file.
    const real = execFileSync('which', ['git'], { env }).toString().trim()
    const bin = join(home, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'git'), `#!/bin/sh\n[ "$1" = var ] && exit 1\nexec "${real}" "$@"\n`)
    await chmod(join(bin, 'git'), 0o755)
    env.PATH = `${bin}${delimiter}${env.PATH}`
    await expect(author()).rejects.toThrow('auto-detection is disabled')
  })
})
