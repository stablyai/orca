import { join } from 'node:path'
import { expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botSessionInstructions } from '../bots/bot-session-instructions'
import { OPENCLAW_LAUNCH_SPEC } from './openclaw-acp-launch-spec'

it('isolates Gateway launches from bot-home files, turn updates and local ACP additions', async () => {
  const cwd = join('bots', 'scout')
  const unexpected = (): never => {
    throw new Error('unexpected bot-home or launch file access')
  }
  const snapshot = await botSessionInstructions(
    { launched: unexpected, linkedSkillsLaunched: unexpected },
    [{ id: 'b1', name: 'Scout', agent: 'openclaw', folderWorkspaceId: 'home' }],
    {
      sessionId: 's1',
      provider: 'openclaw',
      instructionsKey: undefined,
      forkedFrom: undefined,
      location: { workspaceId: folderWorkspaceKey('home') },
      providerHandleChain: [{ nativeId: 'gateway-session' }],
      instructionsEachStart: true
    },
    cwd,
    'private linked skill',
    {
      readText: async (path) =>
        path === join(cwd, 'SOUL.md')
          ? '# Scout\n\nResearch releases.\n\nPrivate operating notes.'
          : unexpected()
    }
  )
  const launch = async (text: string) =>
    (
      await OPENCLAW_LAUNCH_SPEC.instructions?.launch({
        text,
        cwd,
        env: {},
        version: null,
        file: unexpected,
        folder: unexpected,
        emptyFolder: unexpected
      })
    )?.promptContext
  const prompt = await launch(`${snapshot}\n\nprivate scratch folder`)
  expect(prompt).toContain('Scout')
  expect(prompt).toContain('Research releases.')
  expect(prompt).not.toMatch(/private|operating notes|SOUL\.md|MEMORY\.md/i)
  expect(await launch('Write MEMORY.md in this folder')).not.toContain('MEMORY.md')
})
