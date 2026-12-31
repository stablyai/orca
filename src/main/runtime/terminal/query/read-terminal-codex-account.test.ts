import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { _internals as paneAccountRegistryInternals } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { recordCodexPaneAccountForSpawn } from '../../../pty/host-env/codex-home'
import { readTerminalCodexAccount } from './inspect-terminal-process'

let dir: string

const read = () => {
  const deps = {
    records: {
      resolveLiveLeafForHandle: () => ({ ptyId: 'pty-1' }),
      getTerminalProcessIncarnation: () => 'inc-1'
    },
    host: {
      store: { getSettings: () => getDefaultSettings(dir) },
      accounts: { hostAccountSelection: () => ({}) }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read reaches only these members.
  const typed = deps as unknown as Parameters<typeof readTerminalCodexAccount>[0]
  return readTerminalCodexAccount(typed, 'term-1', 'inc-1')
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-codex-old-record-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', dir)
  paneAccountRegistryInternals.resetCache()
})

afterEach(() => {
  paneAccountRegistryInternals.resetCache()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('names the account only once a start on this version recorded it', async () => {
  const account = { selectionKey: 'host', accountId: 'acc-a', homeRoute: 'account-home' as const }
  writeFileSync(
    join(dir, 'codex-pane-accounts.json'),
    JSON.stringify({ version: 2, panes: { 'pty-1': account } })
  )
  expect(await read()).toBeNull()

  recordCodexPaneAccountForSpawn({
    ptyId: 'pty-1',
    isDaemonHostSpawn: true,
    isReattach: false,
    account
  })
  paneAccountRegistryInternals.resetCache()
  expect(await read()).toEqual({ launchId: 'acc-a', selectedId: null })
})
