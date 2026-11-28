import { expect, it } from 'vitest'
import type { SidebarHostOption } from '@/components/sidebar/worktree-list/controls/sidebar-host-options'
import { sessionMenuHostRows } from './native-chat-session-menu-hosts'

function host(
  id: SidebarHostOption['id'],
  label: string,
  extra: Partial<SidebarHostOption> = {}
): SidebarHostOption {
  return {
    id,
    label,
    detail: '',
    kind: id === 'local' ? 'local' : id.startsWith('ssh:') ? 'ssh' : 'runtime',
    health: id === 'local' ? 'local' : 'available',
    presence: 'configured',
    ...extra
  }
}

it('lists the chat host first, then this computer, then the rest by label; drops merged rows; blocks unreachable hosts', () => {
  const rows = sessionMenuHostRows(
    [
      host('local', 'This computer'),
      host('ssh:zeta', 'zeta'),
      host('runtime:mac', 'mac', { aliasHostIds: ['ssh:mac-studio'] }),
      host('ssh:mac-studio', 'mac-studio', { mergedIntoHostId: 'runtime:mac' }),
      host('ssh:broken', 'broken', { health: 'error' })
    ],
    'ssh:mac-studio'
  )
  expect(rows.map((row) => [row.option.id, row.current, row.available])).toEqual([
    ['runtime:mac', true, true],
    ['local', false, true],
    ['ssh:broken', false, false],
    ['ssh:zeta', false, true]
  ])
})
