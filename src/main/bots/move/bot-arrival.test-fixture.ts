import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { BotArrivalState } from '#shared/bots/move/bot-move'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { BotController, type BotControllerDependencies } from '../core/bot-controller'
import { localBotHomeFilesystem } from '../workspaces/bot-home'

export const BOT_ID = 'c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11'
export const move = {
  moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
  botId: BOT_ID,
  installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
  targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
  account: 'ada'
}
export const otherMove = { ...move, moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' }
export type ArrivedChat = NonNullable<BotArrivalState['chats']>[number]
export const chatOf = (sessionId: string, file = sessionId, copy = 1): ArrivedChat => ({
  sessionId,
  copy,
  botMove: move.moveId,
  installationId: move.installationId,
  targetInstallationId: move.targetInstallationId,
  targetSessionId: `${sessionId}-there`,
  file: { id: file, byteLength: 1, sha256: '' },
  label: 'MacBook',
  worktree: 'id:none',
  agent: 'codex'
})
export const input = { name: 'Scout', agent: 'codex' } as const

export let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-arrival-'))
  installFakeAppEnvironment({ getPath: () => root })
})
afterEach(async () => {
  await closeTestStores()
  await rm(root, { recursive: true, force: true })
})

export const homes = () => (existsSync(join(root, 'bots')) ? readdirSync(join(root, 'bots')) : [])
export const waiting = () => readdirSync(join(root, 'arriving-bots'))
export const textOfFile = (path: string) => readFileSync(path, 'utf8')
export const textOf = (...path: string[]) => readFileSync(join(root, ...path), 'utf8')

export type Step = 'take' | undefined
/** What the cloud says to each step; null when its answer is lost. */
export type Says = (step: Step) => { state: string; here: boolean } | { error: string } | null

/** This computer, started on what the last run left on disk. */
export function start(says: Says = () => null) {
  const asked: Step[] = []
  const call = async (_path: string, body: { step?: 'take' } | undefined) => {
    asked.push(body?.step)
    const answer = says(body?.step)
    const no = { ok: false, retryAfterMs: null } as const
    return !answer
      ? { ...no, status: null, error: null }
      : 'error' in answer
        ? { ...no, status: 409, error: answer.error }
        : { ok: true, value: answer }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a step uses only these, and its answers are of its schema.
  const cloud = <ReturnType<NonNullable<BotControllerDependencies['connectorCloud']>>>{
    call,
    withConnection: (run: () => Promise<unknown>) => run(),
    signedInAccount: () => 'ada'
  }
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const deps = {
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (home: Parameters<Store['createFolderWorkspace']>[0]) =>
      store.createFolderWorkspace(home),
    deleteFolderWorkspace: async (id: string) => store.removeFolderWorkspace(id),
    deleteBotAutomations: async () => {},
    installArrivedChat: async (_chat: ArrivedChat, _file: string, _worktree: string) => {},
    botsRoot: () => join(root, 'bots'),
    slackIconsRoot: () => join(root, 'icons'),
    shareRolesFile: () => join(root, 'roles.json'),
    filesystem: { ...localBotHomeFilesystem },
    connectorCloud: () => cloud
  }
  const bots = new BotController(deps)
  return {
    asked,
    store,
    deps,
    bots,
    arrivals: bots.arrivals,
    stop: () => store.freezeWritesAsync(),
    live: () => bots.list().map(({ id, name }) => [id, name])
  }
}
export const arrive = async (to: ReturnType<typeof start>) => {
  expect(await to.arrivals.arrive(move, input)).toMatchObject({ answer: 'absent' })
  return sendHome(to, 1)
}
export const sendHome = (to: ReturnType<typeof start>, copy: number, soul = 'I am Scout') =>
  to.arrivals.keepHome(move, copy, async (folder) => {
    mkdirSync(folder)
    writeFileSync(join(folder, 'SOUL.md'), soul)
    return folder
  })

/** The first write that holds `state` fails, once `meanwhile` has run. */
export function failSaveOf(store: Store, state: string, meanwhile = () => {}) {
  const flush = store.flushPendingOrThrowAsync
  let failed = false
  vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
    if (!failed && store.parts.bots.getBotOfferRow('botArrival', move.moveId)?.state === state) {
      failed = true
      meanwhile()
      await new Promise((resolve) => setImmediate(resolve))
      throw new Error('disk full')
    }
    return flush(...args)
  })
}

export const take = async (to: string) => {
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, `rows of ${basename(to)}`)
}
