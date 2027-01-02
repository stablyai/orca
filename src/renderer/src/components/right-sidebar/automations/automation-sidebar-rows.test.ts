import { describe, expect, it } from 'vitest'
import { automationSidebarRows } from './automation-sidebar-rows'

describe('automationSidebarRows', () => {
  it('keeps local rows in order and drops external-manager rows', () => {
    const row = { key: 'row|h|a1', hostLabel: 'Build host' }
    expect(
      automationSidebarRows([
        { kind: 'external' },
        { kind: 'local', name: 'Nightly', enabled: false, row }
      ])
    ).toEqual([{ key: 'row|h|a1', name: 'Nightly', enabled: false, hostLabel: 'Build host', row }])
  })
})
