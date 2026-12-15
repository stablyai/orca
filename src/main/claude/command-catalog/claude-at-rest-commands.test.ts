import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { discoverSkills } from '../../skills/discovery/skill-native-discovery'
import { ClaudeAtRestCommandCatalog } from './claude-at-rest-commands'

let directory: string | undefined
afterEach(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true })
  }
})

async function writeCommand(accountHome: string, name: string): Promise<void> {
  await mkdir(join(accountHome, 'commands'), { recursive: true })
  await writeFile(
    join(accountHome, 'commands', `${name}.md`),
    '---\ndescription: A command\n---\nDo it.\n'
  )
}

it("lists a resting chat's commands from the account its own next start uses", async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-at-rest-'))
  directory = root
  const workspace = join(root, 'workspace')
  const computerHome = join(root, 'computer-account')
  const botHome = join(root, 'bot-account')
  await mkdir(workspace, { recursive: true })
  await writeCommand(computerHome, 'computer-only')
  await writeCommand(botHome, 'bot-only')
  const chat = (workspaceId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog reads only these fields
    ({
      sessionId: workspaceId,
      provider: 'claude',
      location: { executionHostId: 'local', wslDistro: null, workspaceId },
      // Both chats were created on the computer's account.
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: computerHome }
    }) as unknown as AgentSessionRecord
  const catalog = new ClaudeAtRestCommandCatalog({
    resolveWorkspacePath: async () => workspace,
    resolveAccountHome: async (record) => ({
      variable: 'CLAUDE_CONFIG_DIR',
      path: record.location.workspaceId === 'bot-home' ? botHome : computerHome
    }),
    // Keep the scan inside the test folders.
    discover: (args) => discoverSkills({ ...args, homeDir: join(root, 'home'), refresh: true })
  })
  const accountCommands = async (workspaceId: string) =>
    ((await catalog.settled(chat(workspaceId), 10_000, true)) ?? [])
      .map((command) => command.name)
      .filter((name) => name.endsWith('-only'))

  expect(await accountCommands('bot-home')).toEqual(['bot-only'])
  expect(await accountCommands('plain-folder')).toEqual(['computer-only'])
  catalog.dispose()
})
