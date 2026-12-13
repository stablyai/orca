// A startup terminal and its prompt carry their create request's own signal. A port built for a group
// folder is given none of its own, and must not replace the request's with that.
import { beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { OrcaRuntimeWithGroupFolderSetup } from './runtime-group-folder-setup-host'

const createTerminal = vi.fn(async () => ({ handle: 'term-1' }))
const deliverStartupFollowup = vi.fn(async () => true)
const startupDraftNotPasted = vi.fn()

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ports read only these operations.
const host = Object.assign(Object.create(OrcaRuntimeWithGroupFolderSetup.prototype), {
  shouldProvisionWorktreeInBackground: () => false,
  createTerminal,
  deliverStartupFollowup,
  notifier: { startupDraftNotPasted }
}) as unknown as OrcaRuntimeWithGroupFolderSetup

beforeEach(() => {
  vi.clearAllMocks()
})

it('starts the startup terminal under the signal its request gave', async () => {
  const request = new AbortController()
  const ports = host['localWorktreeTerminalPorts']({}, () => {})

  await ports.createTerminal('id:wt-1', { signal: request.signal })

  expect(createTerminal).toHaveBeenCalledWith(
    'id:wt-1',
    expect.objectContaining({ signal: request.signal })
  )
})

it('delivers the startup follow-up under the signal its request gave, and says whether it was sent', async () => {
  const request = new AbortController()
  const ports = host['localWorktreeTerminalPorts']({}, () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the follow-up is forwarded, never run.
  const terminal = { handle: 'term-1' } as RuntimeTerminalCreate
  const followup = { agent: 'claude' as const, prompt: 'Run the tests.' }

  const sent = ports.sendFollowup('term-1', followup, terminal, { signal: request.signal })

  expect(deliverStartupFollowup).toHaveBeenCalledWith('term-1', followup, {
    signal: request.signal,
    terminalCreation: terminal
  })
  await expect(sent).resolves.toBe(true)
})

it("tells the window of a withheld startup prompt, as it does a window tab's unsent draft", () => {
  const ports = host['localWorktreeTerminalPorts']({}, () => {})

  ports.onPromptWithheld?.({ worktreeId: 'wt-1', tabId: 'tab-1', agent: 'claude', submitted: true })

  expect(startupDraftNotPasted).toHaveBeenCalledWith({
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    agent: 'claude',
    submitted: true
  })
})

it('tells no window of a withheld startup prompt whose terminal is in no tab', () => {
  const ports = host['localWorktreeTerminalPorts']({}, () => {})

  ports.onPromptWithheld?.({ worktreeId: 'wt-1', agent: 'claude', submitted: false })

  expect(startupDraftNotPasted).not.toHaveBeenCalled()
})
