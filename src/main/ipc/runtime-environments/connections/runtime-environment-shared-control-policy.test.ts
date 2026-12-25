import { afterEach, describe, expect, it } from 'vitest'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import {
  NO_SHARED_HOSTS,
  setSharedHosts,
  type SharedHost
} from '#shared/remote-runtime/pairing/shared-host-keys'
import { desktopRuntimeClientCapabilities } from './runtime-environment-shared-control-policy'

const SHARED_ID = 'shared-environment'
const ordinaryHost = {} as SharedHost

afterEach(() => {
  setSharedHosts(NO_SHARED_HOSTS)
})

describe('desktop runtime client capabilities', () => {
  it('advertises workspace sharing for a shared host', () => {
    setSharedHosts({
      host: (environmentId) => (environmentId === SHARED_ID ? ordinaryHost : null),
      environmentIds: () => [SHARED_ID],
      keptEnvironmentIds: () => [SHARED_ID],
      ready: () => Promise.resolve()
    })

    expect(desktopRuntimeClientCapabilities(SHARED_ID)).toEqual([
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      BOTS_SHARE_WORKSPACES_CAPABILITY
    ])
  })
})
