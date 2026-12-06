import { describe, expect, it } from 'vitest'
import { uiForCaller } from './client-ui'
import { getDefaultPersistedState } from '../../../../../shared/orca-profiles/constants'
import { DEFAULT_BRANCH_HIDE_SIBLING_FLOOR_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeDefaultBranchUiUpdates } from '../../../../../shared/workspace-view/default-branch-visibility'

describe('uiForCaller default-branch hide compatibility (STA-21382, R4, R6)', () => {
  const newProfileState: PersistedUIState = {
    ...getDefaultPersistedState('/tmp').ui,
    hideDefaultBranchWorkspace: false,
    defaultBranchHidden: true
  }

  it('sends hideDefaultBranchWorkspace=false and omits defaultBranchHidden for paired clients lacking the sibling-floor capability', () => {
    const legacyPhone = uiForCaller(newProfileState, {
      clientKind: 'mobile',
      pairedDeviceParentId: undefined,
      clientCapabilities: []
    })
    expect(legacyPhone.hideDefaultBranchWorkspace).toBe(false)
    expect('defaultBranchHidden' in legacyPhone).toBe(false)

    const legacyRuntime = uiForCaller(newProfileState, {
      clientKind: 'runtime',
      pairedDeviceParentId: undefined,
      clientCapabilities: undefined
    })
    expect(legacyRuntime.hideDefaultBranchWorkspace).toBe(false)
    expect('defaultBranchHidden' in legacyRuntime).toBe(false)
  })

  it('preserves effective hideDefaultBranchWorkspace=true for capable paired clients and local callers', () => {
    expect(remoteRuntimeClientCapabilities()).toContain(
      DEFAULT_BRANCH_HIDE_SIBLING_FLOOR_CLIENT_CAPABILITY
    )

    const capablePhone = uiForCaller(newProfileState, {
      clientKind: 'mobile',
      pairedDeviceParentId: undefined,
      clientCapabilities: remoteRuntimeClientCapabilities()
    })
    expect(capablePhone.hideDefaultBranchWorkspace).toBe(true)
    // The phone shows its notice only when the host sends this key (R1).
    expect(capablePhone.defaultBranchHiddenNoticeSeen).toBe(false)

    const localCaller = uiForCaller(newProfileState, {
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
    const browserClient = uiForCaller(newProfileState, {
      clientKind: 'runtime',
      pairedDeviceParentId: undefined,
      clientCapabilities: WEB_RUNTIME_CLIENT_CAPABILITIES
    })
    expect(browserClient.hideDefaultBranchWorkspace).toBe(true)
  })

  it('writes default-branch toggles to defaultBranchHidden without mutating legacy hideDefaultBranchWorkspace (R6)', () => {
    const written = normalizeDefaultBranchUiUpdates({ hideDefaultBranchWorkspace: true })
    expect(written).toEqual({ defaultBranchHidden: true })
    expect('hideDefaultBranchWorkspace' in written).toBe(false)

    // Off also reaches the legacy key, so a pre-PR build shows what this one shows.
    const explicitOff = normalizeDefaultBranchUiUpdates({ defaultBranchHidden: false })
    expect(explicitOff).toEqual({ defaultBranchHidden: false, hideDefaultBranchWorkspace: false })
  })
})
