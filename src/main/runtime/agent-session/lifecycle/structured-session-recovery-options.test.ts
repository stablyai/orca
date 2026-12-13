import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { structuredSessionRecoveryOptions } from './structured-session-recovery-options'

let root: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-recovery-rollout-')))
  vi.stubEnv('HOME', join(root, 'user'))
  vi.stubEnv('USERPROFILE', join(root, 'user'))
  vi.stubEnv('CODEX_HOME', '')
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('finds compressed recovery context in the pinned account but excludes the legacy shared copy', async () => {
  const thread = '01a1873b-dd61-7641-926c-60dddd810887'
  const accountHome = join(root, 'account')
  const legacyHome = join(root, 'user-data', 'codex-runtime-home', 'home')
  const rolloutPath = join(
    'sessions',
    '2026',
    '10',
    '29',
    `rollout-2026-10-29T16-06-51-${thread}.jsonl.zst`
  )
  for (const home of [accountHome, legacyHome]) {
    const path = join(home, rolloutPath)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, 'saved')
  }
  const record = agentSessionRecordFixture({
    sessionId: 'recovery',
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: accountHome },
    providerHandleChain: [
      {
        linkId: 'created',
        handle: codexProviderHandle(thread),
        origin: 'created',
        mintedAtFence: 1,
        observedAt: 0
      }
    ]
  })
  const read = (wslDistro: string | null) =>
    structuredSessionRecoveryOptions(
      { ...record, location: { ...record.location, wslDistro } },
      {},
      { cache: {} }
    )
  expect((await read(null)).canSwitchCodexAccount).toBe(true)
  expect((await read('Ubuntu')).canSwitchCodexAccount).toBeUndefined()
  const assertCurrent = () => {}
  expect(await structuredSessionRecoveryOptions(record, {}, { cache: {}, assertCurrent })).toEqual({
    canSwitchAccount: false,
    transcriptPath: join(accountHome, rolloutPath)
  })
  expect(
    await structuredSessionRecoveryOptions(
      { ...record, accountHome: { variable: 'CODEX_HOME', path: legacyHome } },
      {},
      { cache: {}, assertCurrent }
    )
  ).toEqual({ canSwitchAccount: false })
  await rm(join(accountHome, rolloutPath))
  expect((await read(null)).canSwitchCodexAccount).toBeUndefined()
})
