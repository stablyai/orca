// After a bot's task its chat is its person's, with the bot's git settings still around it.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGitHubSignIn } from '#shared/bots/connectors/bot-github-sign-in'
import {
  BOT_GIT_PARAMETERS,
  NEVER_PERSON_GIT_PARAMETERS,
  neverPersonSshEnv
} from '#shared/bots/connectors/bot-github-stand-in-env'
import { runBotGitCredential } from './bot-git-credential'

describe.skipIf(process.platform === 'win32')("git's sign-in after the bot's task", () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'bot-git-credential-'))
    for (const name of ['orca', 'persons']) {
      const script = join(home, name)
      writeFileSync(script, `#!/bin/sh\necho "$*" >> "${script}.calls"\n`)
      chmodSync(script, 0o755)
    }
    writeFileSync(join(home, 'config'), `[credential]\n\thelper = ${join(home, 'persons')}\n`)
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'config'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('ORCA_CLI_COMMAND', join(home, 'orca'))
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(home, { recursive: true, force: true })
  })

  const calls = (name: string): string[] => {
    const file = join(home, `${name}.calls`)
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []
  }

  async function said(operation: string, host = 'github.com', more = ''): Promise<string> {
    const written: string[] = []
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((text) => written.push(String(text)) > 0)
    }
    await runBotGitCredential(
      operation,
      async (): Promise<BotGitHubSignIn> => ({ as: 'computer' }),
      `protocol=https\nhost=${host}\npath=acme/web.git\n${more}\n`
    )
    return written.join('')
  }

  // An SSH remote still goes over https there, so git must say how to get on with one's own key.
  it('says how to go on for who has only an SSH key', async () => {
    vi.stubEnv('ORCA_PERSONS_GIT_SSH_COMMAND', neverPersonSshEnv({}).ORCA_PERSONS_GIT_SSH_COMMAND)
    expect(await said('get')).toMatch(/Start this chat again .*\nquit=1\n$/s)
  })

  it("leaves git as it is for a person's own bot", async () => {
    expect(await said('get')).toBe('')
  })

  it.each(['github.com', 'www.github.com'])(
    "asks the person's helper once, and never itself, for %s",
    async (host) => {
      vi.stubEnv('GIT_CONFIG_PARAMETERS', `${BOT_GIT_PARAMETERS} ${NEVER_PERSON_GIT_PARAMETERS}`)
      const login = 'username=maya\npassword=hers\n'
      await said('get', host)
      await said('store', host, login)
      await said('erase', host, login)
      expect(calls('persons')).toEqual(['get', 'store', 'erase'])
      expect(calls('orca')).toEqual([])
    }
  )

  it('never asks itself in a circle, whatever settings the chat started with', async () => {
    vi.stubEnv('ORCA_BOT_ASKS_PERSONS_GIT', '1')
    await said('get')
    expect(calls('persons')).toEqual([])
  })
})
