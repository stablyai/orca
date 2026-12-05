import { describe, expect, it } from 'vitest'
import { uiForCaller } from './client-ui'
import { getDefaultPersistedState } from '../../../../../shared/orca-profiles/constants'
import { DEFAULT_BRANCH_HIDE_SIBLING_FLOOR_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'

describe('uiForCaller default-branch hide compatibility (STA-21382)', () => {
  const migratedState: PersistedUIState = {
    ...getDefaultPersistedState('/tmp').ui,
    hideDefaultBranchWorkspace: true
  }

  it('sends hideDefaultBranchWorkspace=false to paired clients lacking the sibling-floor capability', () => {
    const legacyPhone = uiForCaller(migratedState, {
      clientKind: 'mobile',
      pairedDeviceParentId: undefined,
      clientCapabilities: []
    })
    expect(legacyPhone.hideDefaultBranchWorkspace).toBe(false)

    const legacyRuntime = uiForCaller(migratedState, {
      clientKind: 'runtime',
      pairedDeviceParentId: undefined,
      clientCapabilities: undefined
    })
    expect(legacyRuntime.hideDefaultBranchWorkspace).toBe(false)
  })

  it('preserves hideDefaultBranchWorkspace=true for capable paired clients and local callers', () => {
    expect(remoteRuntimeClientCapabilities()).toContain(
      DEFAULT_BRANCH_HIDE_SIBLING_FLOOR_CLIENT_CAPABILITY
    )

    const capablePhone = uiForCaller(migratedState, {
      clientKind: 'mobile',
      pairedDeviceParentId: undefined,
      clientCapabilities: remoteRuntimeClientCapabilities()
    })
    expect(capablePhone.hideDefaultBranchWorkspace).toBe(true)

    const localCaller = uiForCaller(migratedState, {
      clientKind: undefined,
      pairedDeviceParentId: undefined,
      clientCapabilities: undefined
    })
    expect(localCaller.hideDefaultBranchWorkspace).toBe(true)
  })

  it('advertises the sibling-floor capability from the browser client so hideDefaultBranchWorkspace persists (R4)', () => {
    expect(WEB_RUNTIME_CLIENT_CAPABILITIES).toContain(
      DEFAULT_BRANCH_HIDE_SIBLING_FLOOR_CLIENT_CAPABILITY
    )
    const browserClient = uiForCaller(migratedState, {
      clientKind: 'runtime',
      pairedDeviceParentId: undefined,
      clientCapabilities: WEB_RUNTIME_CLIENT_CAPABILITIES
    })
    expect(browserClient.hideDefaultBranchWorkspace).toBe(true)
  })
})
