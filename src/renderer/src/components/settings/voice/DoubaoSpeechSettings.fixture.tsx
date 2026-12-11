import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import type { DoubaoSpeechCredentialsSummary } from '../../../../../shared/speech/speech-types'
import { DoubaoSpeechProviderDialog } from './DoubaoSpeechProviderDialog'
import { OpenAiTranscriptionSettingsRow } from './OpenAiTranscriptionSettingsRow'

function cloudSettings(includeDoubao: boolean): React.JSX.Element {
  return (
    <SettingsGroup title="Cloud">
      <OpenAiTranscriptionSettingsRow
        configured={false}
        disabled={false}
        onConfigure={() => {}}
        onClear={() => {}}
      />
      <OpenAiTranscriptionSettingsRow
        variant="compatible"
        configured
        disabled={false}
        onConfigure={() => {}}
        onClear={() => {}}
      />
      {includeDoubao ? (
        <OpenAiTranscriptionSettingsRow
          variant="doubao"
          configured
          disabled={false}
          onConfigure={() => {}}
          onClear={() => {}}
        />
      ) : null}
    </SettingsGroup>
  )
}

const credentials: DoubaoSpeechCredentialsSummary = {
  authMode: 'app-token',
  resourceId: 'volc.seedasr.sauc.duration',
  configured: true
}

export const beforeCloud = defineFixture({
  width: 720,
  render: () => cloudSettings(false)
})

export const afterCloud = defineFixture({
  width: 720,
  render: () => cloudSettings(true)
})

export const credentialDialog = defineFixture({
  width: 520,
  render: () => (
    <DoubaoSpeechProviderDialog
      open
      configured={credentials}
      credentialExists
      credentialReadable
      credentialStatusLoaded
      pendingModelId={null}
      onOpenChange={() => {}}
      onSaved={() => {}}
      onCleared={() => {}}
    />
  )
})
