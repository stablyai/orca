import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KEEP_AWAKE_MAX_AHEAD_MS, readKeepAwakeUntil } from './orcad-keep-awake'
import { installOrcadWorkProbes, readOrcadWorkVerdict } from './orcad-work-verdict'

const NOW = 1_800_000_000_000

function holdFile(text: string | null): string {
  const path = join(mkdtempSync(join(tmpdir(), 'orcad-keep-awake-')), 'keep-awake-until')
  if (text !== null) {
    writeFileSync(path, text)
  }
  return path
}

describe('Orca Cloud keep-awake hold', () => {
  it('holds until the time in the file, and not after', async () => {
    expect(await readKeepAwakeUntil(holdFile(`${NOW + 60_000}\n`), NOW)).toBe(NOW + 60_000)
    expect(await readKeepAwakeUntil(holdFile(`${NOW - 1}`), NOW)).toBeNull()
  })

  it('is no hold when missing, junk, or further out than a session lasts', async () => {
    expect(await readKeepAwakeUntil(holdFile(null), NOW)).toBeNull()
    expect(await readKeepAwakeUntil(holdFile('soon'), NOW)).toBeNull()
    expect(await readKeepAwakeUntil(holdFile(`${NOW + KEEP_AWAKE_MAX_AHEAD_MS + 1}`), NOW)).toBeNull()
  })

  // The verdict is what both the desktop's lease policy and the control plane's cron read.
  it('makes an otherwise idle sandbox read busy while it holds', async () => {
    const install = (held: boolean): void =>
      installOrcadWorkProbes({
        agentStates: () => [],
        automationsBusy: () => false,
        emulatorsBusy: async () => false,
        keepAwakeHeld: async () => held
      })
    install(true)
    expect((await readOrcadWorkVerdict(null, 1)).verdict).toBe('busy')
    install(false)
    expect((await readOrcadWorkVerdict(null, 1)).verdict).toBe('idle')
  })
})
