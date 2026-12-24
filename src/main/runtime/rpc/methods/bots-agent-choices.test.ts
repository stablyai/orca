import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { DSH_LAUNCH_SPEC } from '../../../dsh/dsh-acp-launch-spec'
import { OrcaRuntimeService } from '../../orca-runtime'
import { hostBotAgentChoices, hostOffersNewChatAgent } from './bots-agent-choices'

vi.mock('../../../preflight/workspace-agent-detection', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  detectAgentsOnHost: vi.fn(async () => [])
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('reports a chat-only agent as runnable under terminal default until it is uninstalled', async () => {
  vi.spyOn(DSH_LAUNCH_SPEC, 'installDirectories').mockReturnValue([])
  const bin = mkdtempSync(join(tmpdir(), 'orca-bot-agent-choices-'))
  onTestFinished(() => rmSync(bin, { recursive: true, force: true }))
  const program = join(bin, process.platform === 'win32' ? 'dsh.cmd' : 'dsh')
  writeFileSync(program, '')
  chmodSync(program, 0o755)
  vi.stubEnv('PATH', bin)
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime, 'requireStore').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hostBotAgentChoices reads only agentDefaultSurface, defaultTuiAgent, disabledTuiAgents, and nativeChatProviders.
    {
      getSettings: () => ({ agentDefaultSurface: 'terminal', disabledTuiAgents: [] })
    } as never
  )
  vi.spyOn(runtime, 'subscribeStructuredAgentAvailability').mockImplementation((read) => {
    read([
      { agent: 'dsh', state: 'available', chatProgram: 'available' },
      { agent: 'copilot', state: 'available', chatProgram: 'installable' },
      { agent: 'grok', state: 'refused', reason: 'too-old', chatProgram: 'available' }
    ])
    return () => {}
  })

  const choices = await hostBotAgentChoices(runtime)
  expect(choices.agents).toEqual(['dsh'])
  expect(choices.defaultAgent).toBe('dsh')
  expect(choices.newChatAgents).toEqual([{ agent: 'dsh' }])
  expect(choices.unavailable.dsh).toBeUndefined()
  expect(choices.unavailable.copilot).toBe('not-installed')
  expect(await hostOffersNewChatAgent(runtime, 'dsh')).toBe(true)
  expect(await hostOffersNewChatAgent(runtime, 'copilot')).toBe(false)

  // The snapshot above still calls it available.
  rmSync(program)
  // A relative PATH entry leaves the lookup unable to tell, which is not an uninstall.
  vi.stubEnv('PATH', ['relative-bin', bin].join(delimiter))
  expect((await hostBotAgentChoices(runtime)).unavailable.dsh).toBeUndefined()
  vi.stubEnv('PATH', bin)
  expect((await hostBotAgentChoices(runtime)).unavailable.dsh).toBe('not-installed')
})
