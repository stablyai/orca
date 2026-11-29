import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { COMMAND_CODE_LAUNCH_SPEC } from './command-code-acp-launch-spec'
import { acpLaunchInstructions } from '../acp/launch/acp-instructions'
import { initializeAcpStructuredSession } from '../acp/session/start/acp-structured-handshake'

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** Command Code rebuilds its system prompt from the folder's AGENTS.md at every start, so a chat's
 *  standing instructions must be there when the session opens — and gone once it closes. */
async function openCommandCodeChat(userText: string | null) {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-command-code-open-'))
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-command-code-data-'))
  folders.push(cwd, dataDirectory)
  if (userText !== null) {
    await writeFile(join(cwd, 'AGENTS.md'), `${userText}\n`)
  }
  const instructions = await acpLaunchInstructions(COMMAND_CODE_LAUNCH_SPEC, dataDirectory, {
    sessionId: 'chat-1',
    text: 'Standing instructions for this chat',
    env: {},
    cwd
  })
  const opens: { method: 'session/new' | 'session/load'; instructions: string }[] = []
  let exited = false
  const connection = {
    get exited() {
      return exited
    },
    closed: false,
    stderrTail: () => '',
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
    start: async (params: { sessionId?: string }) => {
      opens.push({
        method: params.sessionId ? 'session/load' : 'session/new',
        instructions: await readFile(join(cwd, 'AGENTS.md'), 'utf8')
      })
      exited = true
      return {
        kind: params.sessionId ? 'loaded' : 'new',
        sessionId: 'command-code-session',
        response: {}
      }
    }
  }
  const launch = {
    spec: COMMAND_CODE_LAUNCH_SPEC,
    cwd,
    env: {},
    ...instructions
  }
  const lane = { dispose: () => {}, translator: { finishLoad: () => {} } }
  const input = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 1 },
    signal: new AbortController().signal,
    deps: {},
    launch,
    connection,
    options: { adoptInitialize: () => {}, adoptSession: () => {} },
    child: {
      ended: false,
      closeRequested: false,
      journalClosed: null,
      connection,
      spec: launch.spec
    },
    abandoned: () => false,
    lanes: { create: () => lane, clear: () => {}, finishLoad: () => null }
  }
  const started = initializeAcpStructuredSession(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start ends right after the open, so only the members above are read.
    input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
  )
  await expect(started).rejects.toThrow('closed while starting')
  return { opens }
}

describe('Command Code chat instructions', () => {
  it('are in the folder AGENTS.md when a new session opens', async () => {
    const { opens } = await openCommandCodeChat(null)
    expect(opens).toHaveLength(1)
    expect(opens[0].method).toBe('session/new')
    expect(opens[0].instructions).toContain('Standing instructions for this chat')
  })

  it('keep the text the user wrote in a file they own', async () => {
    const { opens } = await openCommandCodeChat('My own project rules')
    expect(opens[0].instructions).toContain('My own project rules')
    expect(opens[0].instructions).toContain('Standing instructions for this chat')
  })
})
