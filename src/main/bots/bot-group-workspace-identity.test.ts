import { expect, it } from 'vitest'
import { join } from 'node:path'
import { makeTestBot } from './bot.test-fixture'
import { botSessionPreamble } from './bot-preamble'
import { botHomeFolder } from './bot-home'
import { WORKSPACE_SESSION } from '../runtime/orchestration/db/bot-groups/bot-group-workspace'

it('loads identity and memory only from the trusted bot home in a group execution', async () => {
  const bot = makeTestBot()
  const trusted = botHomeFolder(bot)
  const seen: string[] = []
  const text = await botSessionPreamble(
    [bot],
    {
      sessionId: `${WORKSPACE_SESSION}fixture`,
      workspaceId: 'folder:w1',
      launchDirectory: join(trusted, '..', 'project')
    },
    {
      readText: async (path) => {
        seen.push(path)
        return path.startsWith(trusted) ? 'Trusted identity' : 'Project impostor'
      }
    }
  )
  expect(seen).toEqual(['SOUL.md', 'MEMORY.md'].map((name) => join(trusted, name)))
  expect(text).toContain('Trusted identity')
  expect(text).not.toContain('Project impostor')
  expect(text).not.toContain('Your home is the current folder')
})
