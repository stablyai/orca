import { expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { sessionMenuHost } from './native-chat-session-menu-hosts'

it('names the chat host from its own id: rename, then known name, then raw id; no id is this computer', () => {
  const known = {
    runtimeEnvironments: [
      { id: 'env-1', name: 'mac' },
      { id: 'env-2', name: '  ' }
    ],
    sshTargetLabels: new Map([['box', 'Build box']]),
    hostLabelOverrides: new Map<ExecutionHostId, string>([['ssh:renamed', 'My server']])
  }
  const ids: (ExecutionHostId | null)[] = [
    'runtime:env-1',
    'runtime:env-2',
    'runtime:gone',
    'ssh:box',
    'ssh:plain',
    'ssh:renamed',
    'local',
    null
  ]
  expect(ids.map((id) => sessionMenuHost(id, known))).toEqual([
    { kind: 'runtime', label: 'mac' },
    { kind: 'runtime', label: 'env-2' },
    { kind: 'runtime', label: 'gone' },
    { kind: 'ssh', label: 'Build box' },
    { kind: 'ssh', label: 'plain' },
    { kind: 'ssh', label: 'My server' },
    { kind: 'local', label: null },
    { kind: 'local', label: null }
  ])
})
