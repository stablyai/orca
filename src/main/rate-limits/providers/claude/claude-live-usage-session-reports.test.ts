import { describe, expect, it } from 'vitest'
import { paneKeyPtyId, paneKeyTeardownListeners } from '../../../pty/pane/key-state'
import { ClaudeLiveUsageSessionReports } from './claude-live-usage-session-reports'
import {
  readClaudeStatusLineForm,
  readClaudeStatusLineRateLimits
} from '../../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'

describe('ClaudeLiveUsageSessionReports', () => {
  it('retains every reporting pane until its session changes or the pane closes', () => {
    const reports = new ClaudeLiveUsageSessionReports()
    const now = 1_700_000_000_000
    const session = {
      usedPercent: 90,
      windowMinutes: 300,
      resetsAt: now + 3_600_000,
      resetDescription: null
    }
    try {
      for (let i = 0; i < 70; i++) {
        paneKeyPtyId.set(`pane-${i}`, String(i))
        reports.remember(String(i), null, { session, weekly: null }, now, `pane-${i}`)
      }
      expect(reports.lastWindow('0', null, 'session')?.usedPercent).toBe(90)
      reports.remember('new', null, { session, weekly: null }, now, 'pane-1')
      expect(reports.lastWindow('1', null, 'session')).toBeNull()
      for (const close of paneKeyTeardownListeners) {
        close('pane-0')
      }
      expect(reports.lastWindow('0', null, 'session')).toBeNull()
      expect(reports.lastWindow('new', null, 'session')?.usedPercent).toBe(90)
    } finally {
      for (let i = 0; i < 70; i++) {
        paneKeyPtyId.delete(`pane-${i}`)
      }
      reports.clear()
    }
  })

  it('reads paneKey from statusline forms so one resumed session_id across two panes does not fabricate a reset', () => {
    const now = 1_700_000_000_000
    const resetsAtSec = Math.floor((now + 60 * 60 * 1000) / 1000)
    const formA = readClaudeStatusLineForm({
      paneKey: 'tab-1:leaf-a',
      configDir: '',
      payload: JSON.stringify({
        session_id: 'shared-conv',
        rate_limits: { five_hour: { used_percentage: 50, resets_at: resetsAtSec } }
      })
    })
    const formB = readClaudeStatusLineForm({
      paneKey: 'tab-2:leaf-b',
      configDir: '',
      payload: JSON.stringify({
        session_id: 'shared-conv',
        rate_limits: { five_hour: { used_percentage: 20, resets_at: resetsAtSec } }
      })
    })
    const eventA = readClaudeStatusLineRateLimits(formA!)
    const eventB = readClaudeStatusLineRateLimits(formB!)
    expect(eventA?.paneKey).toBe('tab-1:leaf-a')
    expect(eventB?.paneKey).toBe('tab-2:leaf-b')

    const keyA = JSON.stringify([eventA!.paneKey, eventA!.sessionId])
    const keyB = JSON.stringify([eventB!.paneKey, eventB!.sessionId])
    const reports = new ClaudeLiveUsageSessionReports()
    const winA = {
      usedPercent: 50,
      windowMinutes: 300,
      resetsAt: resetsAtSec * 1000,
      resetDescription: null
    }
    const winB = {
      usedPercent: 20,
      windowMinutes: 300,
      resetsAt: resetsAtSec * 1000,
      resetDescription: null
    }

    reports.remember(keyA, null, { session: winA, weekly: null }, now)
    expect(reports.recordReset(keyB, null, 'session', winB, now)).toBe(false)
  })
})
