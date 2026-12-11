import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { RuntimeProjectAccess } from '../../../../../../shared/remote-runtime/pairing/runtime-project-access'
import { RuntimePairingGeneratorForm } from './RuntimePairingGeneratorForm'
import { isProjectAccessComplete, RuntimeProjectAccessPicker } from './RuntimeProjectAccessPicker'
import { SAMPLE_PROJECTS } from './runtime-project-access-samples'

const TAILNET = { name: 'utun4', address: '100.64.0.10' }

function Form({ initial }: { initial: RuntimeProjectAccess }): React.JSX.Element {
  const [access, setAccess] = useState(initial)
  return (
    <div className="space-y-3">
      <RuntimePairingGeneratorForm
        intent="another"
        loopbackAddress="127.0.0.1"
        networkInterfaces={[TAILNET]}
        disconnectedInterface={null}
        selectedAddress={TAILNET.address}
        refreshingNetworkInterfaces={false}
        isGeneratingPairing={false}
        webClientUrl={null}
        runtimePairingUrl={null}
        copiedTarget={null}
        generatedAddress={null}
        generatedAccessIsCurrent
        grantRemoved={false}
        linkExpiry={null}
        projectAccessPicker={
          <RuntimeProjectAccessPicker
            idPrefix="fixture-pairing-projects"
            projects={SAMPLE_PROJECTS}
            value={access}
            onChange={setAccess}
          />
        }
        projectAccessComplete={isProjectAccessComplete(access)}
        onIntentChange={() => {}}
        onSelectedAddressChange={() => {}}
        onRefreshNetworkInterfaces={() => {}}
        onGenerate={() => {}}
        onCopy={() => {}}
      />
    </div>
  )
}

// "Share this computer" body width, as RuntimeAccessGrantList.fixture.tsx.
const WIDTH = 528

export const sharingTwoProjects = defineFixture({
  width: WIDTH,
  render: () => <Form initial={{ kind: 'projects', repoIds: ['web-app', 'billing'] }} />
})

// No project checked yet: Create link stays off.
export const noProjectChecked = defineFixture({
  width: WIDTH,
  render: () => <Form initial={{ kind: 'projects', repoIds: [] }} />
})
