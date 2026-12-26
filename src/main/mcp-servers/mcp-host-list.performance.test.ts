// Guards PR #49123: listing or checking a host's MCP servers or a bot's tools opens each saved
// credential once, not once per credentialed server, and flipping one server's switch opens only its
// own. A switch already where it's set writes nothing, and a paste of many servers is one write.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { useBotToolCredentialsRoot } from '../bots/tools/bot-tool-credentials'
import { writeBotToolServers } from '../bots/tools/bot-tools-file'
import { botToolsEpoch } from '../bots/tools/bot-tools-revision'
import { listMcpServers, setMcpAgentFileAllowed, setMcpServerAgentEnabled } from './mcp-host-list'
import { addMcpServers } from './mcp-host-list-add'

let opened = 0
const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('mcp-host-perf-credentials-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`sealed(${text})`, 'utf8'),
    decryptString: (cipher) => {
      opened += 1
      return cipher.toString('utf8').replace(/^sealed\((.*)\)$/, '$1')
    },
    describeProtectionGap: () => null
  })
})
afterEach(() => {
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const withHeaders = (count: number, value: string) =>
  Array.from({ length: count }, (_, i) => ({
    name: `server-${i}`,
    url: `https://mcp-${i}.example.com/mcp`,
    transport: 'http' as const,
    headers: { authorization: `${value}-${i}` }
  }))

/** A host list of `count` servers with saved header values, each one credential in the store. */
async function credentialedList(count: number): Promise<string> {
  const folder = tempDir('mcp-host-perf-')
  await writeBotToolServers(folder, withHeaders(count, 'secret'))
  // The first list gives each server its id; what's counted is every list after it.
  await listMcpServers(folder)
  return folder
}

async function opensFor(count: number, work: (folder: string) => Promise<unknown>) {
  const folder = await credentialedList(count)
  opened = 0
  await work(folder)
  return opened
}

// Each server's sign-in; the file's version, which a list doesn't use, opens none.
it('opens each credential once per list, however many servers hold one', async () => {
  const list = (folder: string) => listMcpServers(folder)
  expect(await opensFor(10, list)).toBe(10)
  expect(await opensFor(100, list)).toBe(100)
})

// The answer's sign-in. The write checks no unchanged server's sign-in, and neither read needs a version.
it('opens only the switched server’s credential per switch', async () => {
  const flip = async (folder: string) => {
    const [first] = await listMcpServers(folder)
    opened = 0
    await setMcpServerAgentEnabled(first!.id, 'claude', false, folder)
  }
  expect(await opensFor(10, flip)).toBe(1)
  expect(await opensFor(100, flip)).toBe(1)
})

// Command servers hold no credential, and nothing else's is opened.
it('adds a paste of many servers in one write and one read back', async () => {
  const writes = new Map<number, number>()
  const paste = (count: number) => async (folder: string) => {
    const epoch = botToolsEpoch(folder)
    const servers = Array.from({ length: count }, (_, i) => ({
      name: `command-${i}`,
      command: 'echo',
      args: []
    }))
    expect(await addMcpServers(servers, { nameGiven: false }, folder)).toHaveLength(count)
    writes.set(count, botToolsEpoch(folder) - epoch)
  }
  expect(await opensFor(10, paste(10))).toBe(0)
  expect(await opensFor(100, paste(100))).toBe(0)
  expect(Object.fromEntries(writes)).toEqual({ 10: 1, 100: 1 })
})

// Guards PR #62033: toggling agent-file consent writes top-level metadata only and must open zero credentials.
it('opens zero credentials when toggling agent-file sync consent', async () => {
  const toggle = (folder: string) => setMcpAgentFileAllowed('cursor', true, folder)
  expect(await opensFor(10, toggle)).toBe(0)
  expect(await opensFor(100, toggle)).toBe(0)
})
