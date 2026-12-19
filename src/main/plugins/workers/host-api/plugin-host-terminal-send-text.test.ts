import { afterEach, describe, expect, it, vi } from 'vitest'
import { getBoundPluginHostMethod, type PluginHostServices } from './plugin-host-method-bindings'
import { UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import { clearPluginOpenedTerminals, recordPluginOpenedTerminal } from './plugin-opened-terminals'

const PLUGIN = 'acme.sender'

function harness() {
  const sendTerminalText = vi.fn(async () => ({ accepted: true }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal.sendText reaches only these three services.
  const services = {
    resolveActiveWorktreeContext: async () => ({
      worktreeId: 'wt-active',
      branch: 'main',
      displayName: 'Active'
    }),
    listWorktreeTerminals: async (worktreeId: string) =>
      worktreeId === 'wt-active' ? [{ id: 'term-active' }] : [],
    sendTerminalText
  } as unknown as PluginHostServices
  const send = async (terminalId: string) => {
    const prepared = getBoundPluginHostMethod('terminal.sendText')!.prepare({
      terminalId,
      text: 'ls',
      enter: true
    })
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return prepared.execute({
      pluginId: PLUGIN,
      surface: 'worker',
      services,
      scope: UNSCOPED_PLUGIN_HOST_CALL
    })
  }
  return { send, sendTerminalText }
}

describe('terminal.sendText', () => {
  afterEach(() => clearPluginOpenedTerminals(PLUGIN))

  it('types into a terminal this plugin opened outside the active worktree', async () => {
    const { send, sendTerminalText } = harness()
    recordPluginOpenedTerminal(PLUGIN, 'term-elsewhere')

    await expect(send('term-elsewhere')).resolves.toEqual({ value: { accepted: true } })
    expect(sendTerminalText).toHaveBeenCalledWith('term-elsewhere', { text: 'ls', enter: true })
  })

  it('refuses a terminal outside the active worktree that this plugin did not open', async () => {
    const { send, sendTerminalText } = harness()
    recordPluginOpenedTerminal('other.plugin', 'term-elsewhere')

    await expect(send('term-elsewhere')).rejects.toThrow('terminal is outside the active worktree')
    expect(sendTerminalText).not.toHaveBeenCalled()
    clearPluginOpenedTerminals('other.plugin')
  })

  it('types into any terminal of the active worktree', async () => {
    const { send, sendTerminalText } = harness()

    await expect(send('term-active')).resolves.toEqual({ value: { accepted: true } })
    expect(sendTerminalText).toHaveBeenCalledWith('term-active', { text: 'ls', enter: true })
  })
})
