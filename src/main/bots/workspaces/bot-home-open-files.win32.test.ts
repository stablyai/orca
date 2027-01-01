// Windows moves no folder that something in it holds open, so a bot with a terminal open there could not be
// deleted. Real processes, watchers and files; a rename stands in for the Recycle Bin, which refuses the same.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  watch
} from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment, type AppEnvironment } from '#shared/app-lifecycle/app-environment'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import {
  configureRemoteAiVaultSessionDelete,
  removeAiVaultSessionPathPermanently
} from '../../ai-vault/deletion/ai-vault-remote-delete-registry'
import { initDataPath } from '../../persistence/loading-store/user-data-path'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { registerBotOwnSkillsSuspendListener } from '../skills/bot-own-skills-suspend'
import { botHomeFolder } from './bot-home'
import { moveBotFolderToTrash } from './bot-home-removal'

const bot = makeTestBot({ id: 'scout', folder: 'scout', folderWorkspaceId: 'home' })
const stops: (() => unknown)[] = []
let userData = ''
let home = ''
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a bot's folder is found by this path alone.
const APP = { getPath: () => userData } as unknown as AppEnvironment

/** Like a terminal there: a process whose working folder is `cwd`. Answers its stop, which waits for its exit. */
async function terminalIn(cwd: string): Promise<() => Promise<void>> {
  const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], {
    cwd,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  const exited = once(child, 'exit')
  const stop = async () => {
    child.kill()
    await exited
  }
  stops.push(stop)
  await once(child.stdout, 'data')
  return stop
}

function runtimeWith(sleep: () => Promise<void>, sleepTeammates = async () => {}) {
  const calls: string[] = []
  const parts = {
    stops: { sleepEveryListForWorktree: sleepTeammates },
    window: { headlessServer: false },
    commands: {
      acquireFileWatcherRemoval: async () => ({
        finish: async (moved: boolean) => void calls.push(moved ? 'forgets' : 'watches again')
      })
    },
    workspaces: {
      sleepWorkspaces: async () => {
        calls.push('sleeps')
        await sleep()
        return []
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the move reads only these parts.
  return { runtime: { parts } as unknown as OrcaRuntimeService, calls }
}

beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'orca-bot-open-'))
  setAppEnvironment(APP)
  initDataPath()
  home = botHomeFolder(bot)
  mkdirSync(join(home, 'skills', 'ferry'), { recursive: true })
  await writeFile(join(home, 'SOUL.md'), 'Scout')
  configureRemoteAiVaultSessionDelete({
    removePath: ({ path }) => rename(path, join(userData, 'recycled'))
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()))
  configureRemoteAiVaultSessionDelete({ removePath: removeAiVaultSessionPathPermanently })
  vi.restoreAllMocks()
  await rm(userData, { recursive: true, force: true })
})

const recycled = () => existsSync(join(userData, 'recycled', 'SOUL.md')) && !existsSync(home)

describe.runIf(process.platform === 'win32')('moving a bot folder on Windows', () => {
  it.each(['.', 'skills'])('stops a terminal open in %s, then moves it', async (folder) => {
    const { runtime, calls } = runtimeWith(await terminalIn(join(home, folder)))
    await moveBotFolderToTrash(runtime, bot)
    expect(recycled()).toBe(true)
    expect(calls).toEqual(['sleeps', 'forgets'])
  })

  it("stops a teammate's terminal too, then moves it", async () => {
    const { runtime, calls } = runtimeWith(async () => {}, await terminalIn(home))
    await moveBotFolderToTrash(runtime, bot)
    expect(recycled()).toBe(true)
    expect(calls).toEqual(['sleeps', 'forgets'])
  })

  it('closes the skills watcher, and stops no terminal for it', async () => {
    const watcher = watch(join(home, 'skills'), { recursive: true }, () => {})
    watcher.on('error', () => {})
    stops.push(() => watcher.close())
    stops.push(registerBotOwnSkillsSuspendListener(() => watcher.close()))
    const { runtime, calls } = runtimeWith(async () => {})
    await moveBotFolderToTrash(runtime, bot)
    expect(recycled()).toBe(true)
    expect(calls).toEqual(['forgets'])
  })

  it('leaves the bot whole when another program has a file open', async () => {
    const file = openSync(join(home, 'SOUL.md'), 'r')
    stops.push(() => closeSync(file))
    const { runtime, calls } = runtimeWith(async () => {})
    await expect(moveBotFolderToTrash(runtime, bot)).rejects.toMatchObject({
      data: { botFailure: { code: 'deleteRecycleBinFailed' } }
    })
    expect(readdirSync(home).sort()).toEqual(['SOUL.md', 'skills'])
    expect(calls).toEqual(['sleeps', 'watches again'])
  })
})
