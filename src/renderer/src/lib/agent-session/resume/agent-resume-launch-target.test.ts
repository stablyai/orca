import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { resolveRuntimeHostReportedPlatform } from './agent-resume-launch-target'

describe('resolveRuntimeHostReportedPlatform', () => {
  it('reads a paired machine’s relayed WSL host as Linux before its status arrives', () => {
    const relayed = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'windows-pc',
      hostEnvironmentId: 'wsl-ubuntu'
    })
    expect(resolveRuntimeHostReportedPlatform(new Map(), toRuntimeExecutionHostId(relayed))).toBe(
      'linux'
    )
    expect(
      resolveRuntimeHostReportedPlatform(new Map(), toRuntimeExecutionHostId('windows-pc'))
    ).toBeNull()
  })
})
