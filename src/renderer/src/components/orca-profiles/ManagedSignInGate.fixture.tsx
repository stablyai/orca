import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { ManagedSignInGate } from './ManagedSignInGate'

const BASE_MANAGED: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'local',
  persistence: 'none',
  managedGate: {
    managed: true,
    blocked: true,
    reason: 'sign-in-required',
    allowedOrgIds: ['org_acme'],
    ssoDomainHint: 'acme.com',
    offlineGraceHours: 72,
    source: 'macos-mdm'
  }
}

function GateFrame(): React.JSX.Element {
  return (
    <div className="relative h-[460px] w-full bg-background">
      <ManagedSignInGate contained />
    </div>
  )
}

export const signInRequired = defineFixture({
  width: 720,
  store: { orcaProfileAuthStatus: BASE_MANAGED, orcaProfileSignInProgress: null },
  render: () => <GateFrame />
})

export const orgMismatch = defineFixture({
  width: 720,
  store: {
    orcaProfileAuthStatus: {
      ...BASE_MANAGED,
      state: 'connected',
      persistence: 'encrypted',
      cloud: {
        cloudProfileId: 'prof_1',
        userId: 'usr_1',
        email: 'personal@gmail.com',
        linkedAt: 1
      },
      managedGate: {
        ...BASE_MANAGED.managedGate!,
        reason: 'org-mismatch'
      }
    },
    orcaProfileSignInProgress: null
  },
  render: () => <GateFrame />
})

export const offlineGraceExpired = defineFixture({
  width: 720,
  store: {
    orcaProfileAuthStatus: {
      ...BASE_MANAGED,
      state: 'connected',
      persistence: 'encrypted',
      cloud: {
        cloudProfileId: 'prof_1',
        userId: 'usr_1',
        email: 'alex@acme.com',
        activeOrgId: 'org_acme',
        linkedAt: 1
      },
      managedGate: {
        ...BASE_MANAGED.managedGate!,
        reason: 'offline-grace-expired'
      }
    },
    orcaProfileSignInProgress: null
  },
  render: () => <GateFrame />
})

export const policyInvalid = defineFixture({
  width: 720,
  store: {
    orcaProfileAuthStatus: {
      ...BASE_MANAGED,
      managedGate: {
        ...BASE_MANAGED.managedGate!,
        reason: 'policy-invalid',
        error: 'Invalid allowedOrgIds value in managed policy.'
      }
    },
    orcaProfileSignInProgress: null
  },
  render: () => <GateFrame />
})
