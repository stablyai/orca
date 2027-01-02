import { writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { connectBotTool, finishBotToolSignIn } from './bot-tools-sign-in'
import { writeBotToolServers } from './bot-tools-file'

// Stands in for `claude mcp login`: hands the browser helper a sign-in page and keeps waiting.
const page = vi.hoisted(() => ({ url: '' }))
vi.mock('../../pty/rust-pty-host/pty-backend', () => ({
  spawnUnifiedPty: async (
    _command: string,
    _args: string[],
    options: { env: { BROWSER: string } }
  ) => {
    writeFileSync(`${options.env.BROWSER}.link`, page.url)
    return { onData: () => {}, onExit: () => {}, kill: () => {} }
  }
}))

let root: string
let server: Server | undefined
afterEach(async () => {
  server?.close()
  server = undefined
  await rm(root, { recursive: true, force: true })
})

async function signIn(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), 'bot-tool-sign-in-'))
  const script = join(root, 'cli.cjs')
  await writeFile(script, '')
  await writeBotToolServers(root, [{ name: 'acme', url: 'https://mcp.example.test/mcp' }])
  await connectBotTool('scout', 'acme', async () => ({
    agent: 'claude',
    botId: 'scout',
    folder: root,
    signInFolder: join(root, 'sign-in'),
    otherBotFolders: [],
    command: process.execPath,
    prefixArgs: [script],
    env: {},
    accountHome: join(root, 'account')
  }))
}

// Windows has no browser helper, so there is no callback to paste into.
it.skipIf(process.platform === 'win32')(
  'delivers a return address pasted without http:// to the waiting CLI only',
  async () => {
    const hits: string[] = []
    const callbackServer = createServer((request, response) => {
      hits.push(request.url ?? '')
      response.end()
    })
    server = callbackServer
    await new Promise<void>((resolve) => callbackServer.listen(0, '127.0.0.1', resolve))
    const listening = callbackServer.address()
    if (!listening || typeof listening === 'string') {
      throw new Error('The callback server has no port.')
    }
    const { port } = listening
    page.url = `https://auth.example.test/authorize?redirect_uri=http://127.0.0.1:${port}/callback`
    await signIn()
    const finish = (address: string) => finishBotToolSignIn({ botId: 'scout' }, 'acme', address)
    for (const refused of [
      `127.0.0.1:${port}@evil.example/callback?code=made-up`,
      `127.0.0.1:${port}/other?code=made-up`
    ]) {
      await expect(finish(refused)).rejects.toThrow()
    }
    expect(hits).toEqual([])
    await finish(` 127.0.0.1:${port}/callback?code=made-up `)
    expect(hits).toEqual(['/callback?code=made-up'])
  }
)

// A sign-in page comes from the tool's server, so it must not steer this host's request elsewhere.
it.skipIf(process.platform === 'win32').each([
  ['a non-loopback callback', 'redirect_uri=http://169.254.169.254/latest'],
  ['a second callback', 'redirect_uri=http://127.0.0.1:1/a&redirect_uri=http://127.0.0.1:2/b']
])('refuses to request %s', async (_name, query) => {
  const fetched = vi.spyOn(globalThis, 'fetch')
  page.url = `https://auth.example.test/authorize?${query}`
  await signIn()
  const callback = new URL(page.url).searchParams.get('redirect_uri')
  await expect(
    finishBotToolSignIn({ botId: 'scout' }, 'acme', `${callback}?code=made-up`)
  ).rejects.toThrow()
  expect(fetched).not.toHaveBeenCalled()
  fetched.mockRestore()
})
