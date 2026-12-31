import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ApprovedChatApps } from '#shared/plugins/catalog/plugin-approved-chat-apps'
import { PLUGIN_CHAT_APPS_SINCE } from '#shared/plugins/manifest/plugin-schema-field-docs'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'

const KEY = 'samples.chat'
const CHAT = {
  id: 'chat',
  main: 'worker.js',
  engines: { orca: `>=${PLUGIN_CHAT_APPS_SINCE}` },
  contributes: { chatApps: [{ id: 'chat', name: 'Chat', chatApi: 'trial-2' }] }
}

let folder: string
let stops: (() => Promise<void>)[]
/** What the website answers. */
let answer: () => Response

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'approved')
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  folder = await mkdtemp(join(tmpdir(), 'orca-chat-approval-'))
  stops = []
  answer = () => new Response('not found', { status: 404 })
})
afterEach(async () => {
  await Promise.all(stops.map((stop) => stop()))
  await rm(folder, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const listFile = () => join(folder, 'plugins-data', 'plugin-approved-chat-apps.json')

type Entry = Partial<Omit<ApprovedChatApps['plugins'][number], 'withdrawn'>> & {
  withdrawn?: unknown
}
const publish = (generatedAt: string, ...plugins: Entry[]) => {
  const entries = plugins.map((entry) => ({ pluginKey: KEY, version: '1.0.0', ...entry }))
  answer = () => Response.json({ version: 1, generatedAt, plugins: entries })
}

/** Orca with a chat app plugin that the person approved; `running` counts its live processes. */
async function startOrca(contentHash: string, consentFingerprint: string) {
  const { ApprovedChatAppsService, bindApprovedChatApps } = await import('./chat-app-approval')
  const { PluginService } = await import('../plugin-service')
  const list = new ApprovedChatAppsService(join(folder, 'plugins-data'), async () => answer())
  bindApprovedChatApps(list)
  await list.initialize()
  let running = 0
  const service = new PluginService({
    userDataPath: folder,
    hostVersion: PLUGIN_CHAT_APPS_SINCE,
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: () => ({ [KEY]: consentFingerprint }),
    getDevPluginPaths: () => [],
    workerFactory: async (): Promise<PluginWorkerHandle> => {
      running += 1
      return {
        commands: [],
        invokeCommand: async () => null,
        deliverEvent: () => undefined,
        requestFromPanel: async () => null,
        runHook: async () => null,
        notifyDataChanged: () => undefined,
        lastActivityAt: () => 0,
        inFlightCount: () => 0,
        dispose: async () => {
          running -= 1
        },
        kill: () => undefined,
        onExit: () => undefined
      }
    }
  })
  stops.push(() => service.dispose())
  const { installPluginResidentWorkerWarmer } =
    await import('../workers/worker-admission/plugin-resident-worker')
  installPluginResidentWorkerWarmer(service)
  list.onChanged(() => void service.reconcileActivationState())
  await service.initialize()
  /** Loads the list, and says how many processes run once Orca is through with it. */
  const load = async () => {
    await list.refresh().catch(() => undefined)
    await service.reconcileActivationState()
    // Asks for the process itself too: that ends when it runs or is refused.
    await service.eventDelivery.ensureWorker(service.findValidPlugin(KEY)!).catch(() => undefined)
    return running
  }
  return { service, load, contentHash }
}

async function installChat() {
  const { installTestPlugin } = await import('../plugin-service.test-fixture')
  return installTestPlugin(folder, CHAT, { 'worker.js': 'export default () => {}' })
}

// Its code reads chats and starts the assistant in the owner's name.
it('never runs a chat app plugin whose very files Orca has not checked', async () => {
  const { contentHash, consentFingerprint } = await installChat()
  const { load, service } = await startOrca(contentHash, consentFingerprint)
  expect(await load()).toBe(0)
  publish('2026-01-01T00:00:00Z', { contentHash: 'a'.repeat(64) }, { version: '1.0.0' })
  expect(await load()).toBe(0)
  publish('2026-01-02T00:00:00Z', { contentHash, pluginKey: 'samples.other' })
  expect(await load()).toBe(0)
  expect(service.findApprovedPlugin(KEY)).toBeNull()
  publish('2026-01-03T00:00:00Z', { contentHash })
  expect(await load()).toBe(1)
})

it('keeps a running plugin whatever is wrong with the list, also after a restart', async () => {
  const { contentHash, consentFingerprint } = await installChat()
  const { load, service } = await startOrca(contentHash, consentFingerprint)
  publish('2026-01-05T00:00:00Z', { contentHash })
  expect(await load()).toBe(1)
  const wrong: (() => void)[] = [
    () => (answer = () => new Response('gone', { status: 503 })),
    () => (answer = () => new Response('<html>Please sign in</html>')),
    () =>
      (answer = () => {
        throw new Error('offline')
      }),
    () => publish('2026-01-04T00:00:00Z'), // older
    () => publish('2999-01-01T00:00:00Z'), // from the future
    () => publish('2026-01-06T00:00:00Z'), // the entry is missing
    () => publish('2026-01-07T00:00:00Z', { contentHash: 'not a hash' })
  ]
  for (const happens of wrong) {
    happens()
    expect(await load()).toBe(1)
  }
  answer = () => new Response('gone', { status: 503 })
  await service.dispose()
  const again = await startOrca(contentHash, consentFingerprint)
  expect(await again.load()).toBe(1)
})

it('stops a version that Orca takes back, for good', async () => {
  const { contentHash, consentFingerprint } = await installChat()
  const { load, service } = await startOrca(contentHash, consentFingerprint)
  publish('2026-01-01T00:00:00Z', { contentHash })
  expect(await load()).toBe(1)
  publish('2026-01-02T00:00:00Z', { contentHash, withdrawn: { reason: 'It tells others.' } })
  expect(await load()).toBe(0)
  // Later lists that forget to say so, or say it wrong.
  for (const [day, withdrawn] of [undefined, false, null].entries()) {
    publish(`2026-01-1${day}T00:00:00Z`, { contentHash, withdrawn })
    expect(await load()).toBe(0)
  }
  await service.dispose()
  const again = await startOrca(contentHash, consentFingerprint)
  expect(await again.load()).toBe(0)
})

it.each([
  ['from the future', '2999-01-01T00:00:00Z'],
  ['older than the one Orca has', '2025-01-01T00:00:00Z']
])('stops a version that a list takes back whose date is %s', async (_, generatedAt) => {
  const { contentHash, consentFingerprint } = await installChat()
  const { load, service } = await startOrca(contentHash, consentFingerprint)
  publish('2026-01-01T00:00:00Z', { contentHash })
  expect(await load()).toBe(1)
  publish(generatedAt, { contentHash, version: '', withdrawn: { reason: 'It tells others.' } })
  expect(await load()).toBe(0)
  await service.dispose()
  answer = () => new Response('gone', { status: 503 })
  const again = await startOrca(contentHash, consentFingerprint)
  expect(await again.load()).toBe(0)
  // The wrong date itself was not kept: later lists still count.
  publish('2026-01-02T00:00:00Z', { contentHash: 'a'.repeat(64) })
  await again.load()
  expect(await readFile(listFile(), 'utf8')).toContain('2026-01-02')
})

it('stops a version that Orca takes back while the disk is full', async () => {
  const { contentHash, consentFingerprint } = await installChat()
  const { load, service } = await startOrca(contentHash, consentFingerprint)
  publish('2026-01-01T00:00:00Z', { contentHash })
  expect(await load()).toBe(1)
  const files = await import('../installation/plugin-atomic-file-write')
  vi.spyOn(files, 'writePluginFileAtomically').mockRejectedValue(new Error('ENOSPC'))
  // Nothing was taken back, so what Orca knew has to outlive the restart.
  publish('2026-01-02T00:00:00Z', { contentHash })
  expect(await load()).toBe(1)
  expect(await readFile(listFile(), 'utf8')).toContain('2026-01-01')
  publish('2026-01-03T00:00:00Z', { contentHash, withdrawn: { reason: 'It tells others.' } })
  expect(await load()).toBe(0)
  await service.dispose()
  answer = () => new Response('gone', { status: 503 })
  const again = await startOrca(contentHash, consentFingerprint)
  expect(await again.load()).toBe(0)
})

// Both would go on with the assistant, in the owner's name, without the plugin.
it('ends the automations and terminals of a version that Orca takes back, and of no other', async () => {
  const { contentHash, consentFingerprint } = await installChat()
  const { load, service } = await startOrca(contentHash, consentFingerprint)
  const { installPluginAutomationOwnershipEnd } =
    await import('../contributions/plugin-automation-ownership')
  const terminals = await import('../workers/host-api/plugin-opened-terminals')
  const by = (pluginKey: string) => ({
    id: pluginKey,
    createdAt: 1,
    createdBy: { kind: 'plugin', pluginKey }
  })
  const paused: string[] = []
  const closed: string[] = []
  type Automations = Parameters<typeof installPluginAutomationOwnershipEnd>[1]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these fields of an automation.
  const automations = {
    listForScope: () => ({
      automations: [by(KEY), by('samples.other')].filter(({ id }) => !paused.includes(id))
    }),
    updateMany: async (entries: { id: string }[]) => {
      paused.push(...entries.map(({ id }) => id))
      return []
    }
  } as unknown as Automations
  installPluginAutomationOwnershipEnd(service, automations)
  terminals.installPluginOpenedTerminalPruning(service, async (id) => closed.push(id))
  publish('2026-01-01T00:00:00Z', { contentHash })
  expect(await load()).toBe(1)
  const opened = Array.from({ length: 200 }, (_, at) => `terminal-${at}`)
  opened.forEach((id) => terminals.recordPluginOpenedTerminal(KEY, id))
  answer = () => new Response('gone', { status: 503 })
  expect(await load()).toBe(1)
  expect([paused, closed]).toEqual([[], []])
  publish('2026-01-02T00:00:00Z', { contentHash, withdrawn: { reason: 'It tells others.' } })
  expect(await load()).toBe(0)
  await vi.waitFor(() => expect([paused, closed]).toEqual([[KEY], opened]))
})

// Stored as taken back, it would stay so on every computer that saw the mistake.
it.each([[false], [null], ['yes'], [{}], [{ because: 1 }]])(
  'keeps a healthy plugin running through an entry with withdrawn: %j',
  async (withdrawn) => {
    const { contentHash, consentFingerprint } = await installChat()
    const { load, service } = await startOrca(contentHash, consentFingerprint)
    publish('2026-01-01T00:00:00Z', { contentHash })
    expect(await load()).toBe(1)
    publish('2026-01-02T00:00:00Z', { contentHash, withdrawn })
    expect(await load()).toBe(1)
    await service.dispose()
    const again = await startOrca(contentHash, consentFingerprint)
    expect(await again.load()).toBe(1)
    publish('2026-01-03T00:00:00Z', { contentHash })
    expect(await again.load()).toBe(1)
  }
)

it('installs a chat app plugin only once Orca has checked it, and any other as before', async () => {
  await startOrca('', '')
  const { installPluginFromLocalPath } = await import('../installation/plugin-install')
  const { hashPluginTree } = await import('../artifacts/plugin-content-hash')
  const install = async (id: string, contributes: object) => {
    const sourcePath = join(folder, `source-${id}`)
    await mkdir(sourcePath, { recursive: true })
    const { testPluginManifest } = await import('../plugin-service.test-fixture')
    await writeFile(
      join(sourcePath, 'orca-plugin.json'),
      JSON.stringify({ ...testPluginManifest({ ...CHAT, id, contributes }) })
    )
    await writeFile(join(sourcePath, 'worker.js'), 'export default () => {}')
    const hash = await hashPluginTree(sourcePath)
    const input = {
      pluginsDir: join(folder, 'plugins'),
      sourcePath,
      hostVersion: PLUGIN_CHAT_APPS_SINCE
    }
    return {
      contentHash: hash.ok ? hash.hash : '',
      again: () => installPluginFromLocalPath(input),
      first: await installPluginFromLocalPath(input)
    }
  }
  expect((await install('plain', {})).first).toMatchObject({ ok: true })
  const { first, again, contentHash } = await install('chat', CHAT.contributes)
  const cannotSay = { ok: false, error: 'Couldn’t check this plugin. Try again later.' }
  expect(first).toEqual(cannotSay)
  publish('2026-01-01T00:00:00Z')
  expect(await again()).toEqual({
    ok: false,
    error: 'Orca has not checked this version of the plugin yet.'
  })
  publish('2026-01-01T00:00:00Z', { contentHash })
  expect(await again()).toMatchObject({ ok: true })
  // It may have been taken back since.
  answer = () => new Response('gone', { status: 503 })
  expect(await again()).toEqual(cannotSay)
  publish('2026-01-02T00:00:00Z', { contentHash, withdrawn: { reason: 'It tells others.' } })
  expect(await again()).toEqual({ ok: false, error: 'It tells others.' })
  answer = () => new Response('gone', { status: 503 })
  expect(await again()).toEqual({ ok: false, error: 'It tells others.' })
})
