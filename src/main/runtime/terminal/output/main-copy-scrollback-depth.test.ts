import { expect, it } from 'vitest'
import { loadHeadlessEmulator } from '../../../daemon/emulation/headless-emulator-loader'
import { OrcaRuntimeService } from '../../orca-runtime'

// An SSH relay keeps no history, so main's copy is all a hidden pane can repaint from.
it('keeps every row printed after the scrollback setting is raised mid-session', async () => {
  await loadHeadlessEmulator()
  let terminalScrollbackRows = 5_000
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: output tracking reads only these members.
  const store = {
    getSettings: () => ({ terminalScrollbackRows }),
    getRepos: () => [],
    getAllWorktreeMeta: () => ({})
  } as unknown as ConstructorParameters<typeof OrcaRuntimeService>[0]
  const runtime = new OrcaRuntimeService(store)
  const rows = Array.from({ length: 8_000 }, (_, i) => `row-${String(i).padStart(4, '0')}`)

  runtime.onPtyData('ssh-pane', `${rows[0]}\r\n`, 1_000)
  terminalScrollbackRows = 12_000
  runtime.onPtyData('ssh-pane', `${rows.slice(1).join('\r\n')}\r\n`, 1_000)

  const revealed = await runtime.serializeHiddenOutputRecoveryBuffer('ssh-pane', {
    scrollbackRows: terminalScrollbackRows
  })
  expect(revealed?.data.match(/row-\d{4}/g)).toEqual(rows)
})
