import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MobileTabSelectionPersistence } from './loading-store/profile-preferences/mobile-tab-selection-persistence'
import type { PersistedMobileClientTabSelections } from '../../shared/orca-profiles/persisted-state-types'

vi.mock('./loading-store/profile-writing/write-scheduling', () => ({
  scheduleSave: vi.fn()
}))

const exposed = {
  activeTabId: null,
  activeGroupId: null,
  activeTabIdByGroupId: {},
  exposedOnly: true as const
}
const exposure: PersistedMobileClientTabSelections = {
  phone: { 'wt-1': exposed }
}

let dir = ''

/** Models the profile-state flush: `confirm` decides when (or whether) the started write lands. */
function persistence(confirm: () => Promise<void>, saved: PersistedMobileClientTabSelections = {}) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the class reads only these two runtime fields.
  const runtime = {
    state: { mobileClientTabSelectionsByDeviceId: saved },
    dataFile: join(dir, 'orca-data.json')
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the class calls only these two barriers.
  const flushBarriers = {
    flushTracked: vi.fn(),
    flushPendingOrThrowAsync: vi.fn(confirm)
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scheduling only reaches the mocked scheduleSave.
  return new MobileTabSelectionPersistence(runtime, {} as never, flushBarriers)
}

/** A host that crashed: the in-memory state is gone, only the files under `dir` remain. */
const restarted = () => persistence(() => Promise.resolve()).getMobileClientTabSelections()

describe('mobile tab selection exposure marker', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-exposure-marker-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps an exposure whose asynchronous write never landed before a crash', () => {
    persistence(() => new Promise<void>(() => {})).setMobileClientTabSelections(exposure, {
      durable: true
    })
    expect(restarted()).toEqual(exposure)
  })

  it('keeps an exposure while profile maintenance refuses the write', async () => {
    const refused = Promise.reject(new Error('Cannot flush while persistence is finalized'))
    persistence(() => refused).setMobileClientTabSelections(exposure, {
      durable: true
    })
    await refused.catch(() => {})
    expect(restarted()).toEqual(exposure)
  })

  it('drops the marker once the write is confirmed', async () => {
    const write = Promise.resolve()
    persistence(() => write).setMobileClientTabSelections(exposure, {
      durable: true
    })
    await write
    await Promise.resolve()
    expect(restarted()).toEqual({})
  })

  it('adds a lost exposure only where the saved state has none, never over a pick', () => {
    persistence(() => new Promise<void>(() => {})).setMobileClientTabSelections(
      { phone: { 'wt-1': exposed, 'wt-2': exposed } },
      { durable: true }
    )
    const pick = { ...exposed, exposedOnly: undefined, activeTabId: 'chat' }
    const saved = { phone: { 'wt-1': pick } }
    expect(persistence(() => Promise.resolve(), saved).getMobileClientTabSelections()).toEqual({
      phone: { 'wt-1': pick, 'wt-2': exposed }
    })
  })

  it('refuses a durable exposure whose marker cannot be written, leaving the saved state alone', () => {
    const lost = persistence(() => Promise.resolve())
    rmSync(dir, { recursive: true, force: true })
    expect(() => lost.setMobileClientTabSelections(exposure, { durable: true })).toThrow()
    expect(lost.getMobileClientTabSelections()).toEqual({})
  })

  it('does not bring back a client or worktree forgotten while its marker was pending', () => {
    const host = persistence(() => new Promise<void>(() => {}))
    host.setMobileClientTabSelections(
      { phone: { 'wt-1': exposed, 'wt-2': exposed }, tablet: { 'wt-1': exposed } },
      { durable: true }
    )
    // forgetWorktree and forgetClient persist without the durable flag.
    host.setMobileClientTabSelections({ phone: { 'wt-1': exposed } })
    expect(restarted()).toEqual({ phone: { 'wt-1': exposed } })
  })

  it('writes no marker for a routine selection', () => {
    persistence(() => Promise.resolve()).setMobileClientTabSelections(exposure)
    expect(readdirSync(dir)).toEqual([])
  })
})
