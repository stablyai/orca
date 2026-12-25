import { homedir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import {
  MOVED_REPO,
  seedRecordedWslMove
} from '../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import type { ClaudeCliLaunch } from './claude-cli-flag-support'
import { prewarmClaudeCliFlags } from './claude-cli-flag-prewarm'

let cleanup = (): void => {}
afterEach(() => cleanup())

it('never runs the startup check in a folder that may be in WSL, where it could start a stopped distro', async () => {
  const share = '\\\\wsl.localhost\\Ubuntu\\home\\dev'
  ;({ cleanup } = await seedRecordedWslMove(
    { ...MOVED_REPO, path: 'Z:\\repo-1' },
    { mappedDrives: [{ letter: 'Z', share }] }
  ))
  const chats = [
    { workspaceId: 'repo-1::Z:\\repo-1', launchDirectory: 'Z:\\repo-1\\app' },
    { workspaceId: 'repo-2::other', launchDirectory: `${share}\\repo-2` },
    { workspaceId: 'repo-3::local', launchDirectory: '/projects/repo-3' }
  ].map(({ workspaceId, launchDirectory }, index) => ({
    ...agentSessionRecordFixture({
      sessionId: `chat-${index}`,
      provider: 'claude',
      location: { workspaceId, wslDistro: null }
    }),
    launchDirectory
  }))
  const ranIn: string[] = []
  await prewarmClaudeCliFlags({
    resolveCommand: () => ({ command: 'claude', prefixArgs: [] }),
    resolveEnv: () => ({}),
    resolveInheritedEnv: async () => ({}),
    cliFlags: { prewarm: (launch: Pick<ClaudeCliLaunch, 'cwd'>) => void ranIn.push(launch.cwd) },
    store: {
      listVisibleSessionIds: () => chats.map(({ sessionId }) => sessionId),
      getRecord: (id) => chats.find(({ sessionId }) => sessionId === id) ?? null
    }
  })
  expect(ranIn).toEqual([homedir(), '/projects/repo-3'])
})
