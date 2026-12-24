import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { claudeRecord } from '../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import {
  claudeLastLaunchedHome,
  claudeLaunchResumesTranscript
} from '../structured/launch/claude-structured-launch-home'
import { claudeForkForRewind, readClaudePromptParentUuid } from './claude-rewind-fork'

const SOURCE = '11111111-1111-4111-8111-111111111111'
const BUCKET = '-Users-someone-project'
let root = ''

afterEach(async () => {
  installClaudeProfileRouter(undefined)
  await rm(root, { recursive: true, force: true })
})

function row(type: 'user' | 'assistant', uuid: string, parentUuid: string | null) {
  return {
    type,
    uuid,
    parentUuid,
    sessionId: SOURCE,
    isSidechain: false,
    cwd: '/Users/someone/project',
    timestamp: '2026-12-11T17:00:00.000Z',
    message:
      type === 'user'
        ? { role: 'user', content: uuid }
        : { id: `msg_${uuid}`, role: 'assistant', content: [{ type: 'text', text: uuid }] }
  }
}

it('writes a rewind fork where the chat last launched, so its next launch can resume it', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-rewind-'))
  const startHome = join(root, 'claude-profiles', 'account', 'home')
  const systemHome = join(root, 'system-claude')
  await mkdir(join(startHome, 'projects'), { recursive: true })
  await mkdir(join(systemHome, 'projects', BUCKET), { recursive: true })
  const rows = [row('user', 'u1', null), row('assistant', 'a1', 'u1'), row('user', 'u2', 'a1')]
  await writeFile(
    join(systemHome, 'projects', BUCKET, `${SOURCE}.jsonl`),
    `${rows.map((value) => JSON.stringify(value)).join('\n')}\n`
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rewind and the launch check read only these two homes.
  const router = {
    accountHomes: () => [startHome],
    systemDefaultHome: () => systemHome
  } as unknown as ClaudeProfileRouter
  installClaudeProfileRouter(router)
  // Started under a managed account, then launched under the system default it routes to now.
  const record: AgentSessionRecord = {
    ...claudeRecord('u2', SOURCE),
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: startHome },
    launchedAccount: { fence: 2, accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: systemHome } }
  }

  const result = await claudeForkForRewind({
    record,
    beforeMessage: { sessionId: SOURCE, uuid: 'u2' },
    rewindOperationId: 'rewind-1'
  })

  if (!result.ok) {
    throw new Error(`rewind refused: ${result.reason}`)
  }
  await expect(
    claudeLaunchResumesTranscript({
      router,
      leafUuid: 'a1',
      providerSessionId: result.fork.sessionId,
      claudeConfigDir: systemHome,
      recordHome: startHome
    })
  ).resolves.toBe(true)

  // If the system default later moves, the fork in the last-launched home is still refused.
  const movedHome = join(root, 'moved-system-claude')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch check reads only these two homes.
  const movedRouter = {
    accountHomes: () => [startHome],
    systemDefaultHome: () => movedHome
  } as unknown as ClaudeProfileRouter
  await expect(
    claudeLaunchResumesTranscript({
      router: movedRouter,
      leafUuid: 'a1',
      providerSessionId: result.fork.sessionId,
      claudeConfigDir: movedHome,
      recordHome: startHome,
      launchedHome: claudeLastLaunchedHome(record)
    })
  ).rejects.toMatchObject({ reason: 'historyInOtherAccount' })
})

it('cuts a /compact ahead of its boundary, and a later prompt after it', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-rewind-'))
  await mkdir(join(root, 'projects', BUCKET), { recursive: true })
  const local = (uuid: string, parentUuid: string, content: string, isMeta = false) => ({
    ...row('user', uuid, parentUuid),
    isMeta,
    message: { role: 'user', content }
  })
  // The order Claude Code 2.1.357 saves a manual compaction in: boundary and summary first.
  const rows = [
    row('user', 'u1', null),
    row('assistant', 'a1', 'u1'),
    {
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'b1',
      parentUuid: null,
      logicalParentUuid: 'a1',
      isSidechain: false,
      sessionId: SOURCE
    },
    { ...local('s1', 'b1', 'Summary'), isCompactSummary: true },
    local('c0', 's1', '<local-command-caveat>Caveat</local-command-caveat>', true),
    local('c1', 'c0', '<command-name>/compact</command-name>'),
    local('o1', 'c1', '<local-command-stdout>Compacted</local-command-stdout>'),
    row('user', 'u2', 'o1'),
    row('assistant', 'a2', 'u2'),
    // A second /compact that compacted nothing keeps the first boundary behind it.
    local('c2', 'a2', '<command-name>/compact</command-name>'),
    // A boundary that doesn't say what it continues.
    { type: 'system', subtype: 'compact_boundary', uuid: 'b2', parentUuid: null },
    local('c3', 'b2', '<command-name>/compact</command-name>')
  ]
  await writeFile(
    join(root, 'projects', BUCKET, `${SOURCE}.jsonl`),
    `${rows.map((value) => JSON.stringify(value)).join('\n')}\n`
  )
  const parentOf = (promptUuid: string) =>
    readClaudePromptParentUuid({
      providerSessionId: SOURCE,
      promptUuid,
      claudeConfigDir: root
    })

  expect(await parentOf('c1')).toBe('a1')
  expect(await parentOf('u2')).toBe('o1')
  expect(await parentOf('c2')).toBe('a2')
  expect(await parentOf('c3')).toBeUndefined()
})
