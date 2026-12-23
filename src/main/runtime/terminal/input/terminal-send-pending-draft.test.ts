import { afterEach, describe, expect, it } from 'vitest'
import { loadHeadlessEmulator } from '../../../daemon/emulation/headless-emulator-loader'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { TERMINAL_SEND_METHODS } from '../../rpc/methods/terminal/terminal-send-method'

const PTY = 'pty-claude'
const RULE = '─'.repeat(80)
const PROMPT = 'Status update: the build is green.'
const DRAFT = 'Refactor the login page so that it'

/** Claude's framed composer with its simulated caret: `text` painted after `❯ `, cursor at `column`. */
const composer = (text: string, column: number): string =>
  `\x1b[?25l\x1b[2J\x1b[H✻ Cogitated for 6s\r\n${RULE}\r\n❯ ${text}\r\n${RULE}\x1b[3;${column}H`
const CARET = '\x1b[7m \x1b[27m'
const DRAFTED = composer(`${DRAFT}${CARET}`, 3 + DRAFT.length)
const SUGGESTED = composer('\x1b[7mR\x1b[27m\x1b[2mun the full test suite\x1b[22m', 3)

let exitPane = (): unknown => undefined

async function startClaudePane(screen: string) {
  await loadHeadlessEmulator()
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  const pasted = Promise.withResolvers<string>()
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      pasted.resolve(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    getSize: () => ({ cols: 80, rows: 24 })
  })
  runtime['registerPty'](PTY, 'wt-claude')
  const pty = runtime['ptysById'].get(PTY)!
  pty.launchAgent = 'claude'
  const handle = runtime['issuePtyHandle'](pty)
  let now = 10_000
  const paint = (data: string) => runtime.onPtyData(PTY, data, ++now)
  paint(screen)
  await runtime['headlessTerminals'].get(PTY)!.writeChain
  exitPane = () => runtime.onPtyExit(PTY, 0)
  return { runtime, handle, writes, paint, pasted: pasted.promise }
}

/** What `orca terminal send --text … --enter` comes to: the bytes written, or its answer if none were. */
function sendFromCli(pane: Awaited<ReturnType<typeof startClaudePane>>, text = PROMPT) {
  const { runtime, handle, pasted } = pane
  const answer = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS }).dispatch({
    id: 'request-1',
    authToken: 'test-token',
    method: 'terminal.send',
    params: {
      terminal: handle,
      text,
      enter: true,
      agentPrompt: true,
      client: { id: 'orca-cli', type: 'desktop' }
    }
  })
  return Promise.race([pasted, answer])
}

describe('terminal.send into a composer with unsent text (#16289)', () => {
  afterEach(async () => {
    await exitPane()
  })

  it('writes nothing over a draft and returns it', async () => {
    const pane = await startClaudePane(DRAFTED)
    expect(await sendFromCli(pane)).toMatchObject({
      ok: true,
      result: {
        send: {
          accepted: false,
          bytesWritten: 0,
          refusedReason: 'pending-input',
          pendingInput: DRAFT
        }
      }
    })
    expect(pane.writes).toEqual([])
  })

  it('sends over a dim suggestion whose first letter sits under the caret', async () => {
    expect(await sendFromCli(await startClaudePane(SUGGESTED))).toContain(PROMPT)
  })

  it('sends when the composer already holds the same prompt', async () => {
    expect(await sendFromCli(await startClaudePane(DRAFTED), DRAFT)).toContain(DRAFT)
  })

  it('sends on a reattached pane, whose frame cannot tell a suggestion from a draft', async () => {
    const pane = await startClaudePane(DRAFTED)
    pane.runtime['providerSnapshotPreferredPtys'].add(PTY)
    expect(await sendFromCli(pane)).toContain(PROMPT)
  })

  it('refuses a draft typed while beforeWrite runs', async () => {
    const { runtime, handle, writes, paint, pasted } = await startClaudePane(composer(CARET, 3))
    const send = runtime.sendTerminalAgentPrompt(handle, PROMPT, {
      inputKind: 'driving',
      beforeWrite: () => {
        paint(DRAFTED)
      }
    })
    await expect(Promise.race([pasted, send])).rejects.toMatchObject({
      message: 'agent_prompt_pending_input',
      pendingInput: DRAFT
    })
    expect(writes).toEqual([])
  })
})
