import '@/assets/mobile-page.css'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { HeroPaired } from '../mobile/MobileHeroPairedDevices'
import { MobileSettingsPane } from '../settings/mobile/MobileSettingsPane'
import { RuntimeAddServerDialog } from '../settings/runtime-environments/pairing/runtime-add-server-dialog'
import { RuntimeShareComputerSection } from '../settings/runtime-environments/pairing/runtime-share-computer-section'

const SEEN = Date.parse('2026-12-20T12:00:00Z')
const phone = { deviceId: 'phone-1', name: 'Sample phone', pairedAt: SEEN, lastSeenAt: SEEN }

function restrict(): void {
  const { mobile, orcaProfiles } = window.api
  Reflect.set(window.api, 'orcaProfiles', { ...orcaProfiles, remoteAccessDisabled: true })
  Reflect.set(window.api, 'mobile', {
    ...mobile,
    listDevices: async () => ({ devices: [phone] }),
    listRuntimeAccessGrants: async () => ({
      grants: [{ deviceId: 'laptop-1', name: 'Sample laptop', createdAt: SEEN, lastSeenAt: SEEN }]
    })
  })
}

export const settings = defineFixture({
  width: 720,
  setup: restrict,
  render: () => (
    <ConfirmationDialogProvider>
      <MobileSettingsPane />
    </ConfirmationDialogProvider>
  )
})

export const pairedPhones = defineFixture({
  width: 520,
  setup: restrict,
  render: () => (
    <div className="mobile-page-root">
      <HeroPaired devices={[phone]} onRevoke={() => {}} revokingDeviceIds={[]} />
    </div>
  )
})

export const shareComputer = defineFixture({
  width: 720,
  setup: restrict,
  render: () => <RuntimeShareComputerSection />
})

export const addServer = defineFixture({
  width: 640,
  setup: restrict,
  render: () => (
    <RuntimeAddServerDialog
      open
      name=""
      accessLink=""
      busy={false}
      failure={null}
      onNameChange={() => {}}
      onAccessLinkChange={() => {}}
      onClose={() => {}}
      onCloseAutoFocus={() => {}}
      onSubmit={() => {}}
    />
  )
})
