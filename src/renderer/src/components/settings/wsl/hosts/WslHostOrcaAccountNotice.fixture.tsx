import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { WslHostOrcaAccountNoticeView } from './WslHostOrcaAccountNotice'

const noop = (): void => {}
const WIDTH = 560

export const rowSignedOut = defineFixture({
  width: WIDTH,
  render: () => (
    <div className="p-4">
      <WslHostOrcaAccountNoticeView
        hostName="Ubuntu"
        account={{ state: 'signed-out', storage: { kind: 'os-keychain' } }}
        signIn={{ phase: 'idle' }}
        updateRequired={false}
        variant="row"
        onSignIn={noop}
        onCancel={noop}
        onCopyLink={noop}
      />
    </div>
  )
})

export const rowWaitingApproval = defineFixture({
  width: WIDTH,
  render: () => (
    <div className="p-4">
      <WslHostOrcaAccountNoticeView
        hostName="Ubuntu"
        account={{ state: 'signed-out', storage: { kind: 'os-keychain' } }}
        signIn={{
          phase: 'waiting',
          prompt: {
            kind: 'approve-in-browser',
            verificationUrl: 'https://login.onorca.dev/device?code=WXYZ-4821',
            userCode: 'WXYZ-4821',
            machineLabel: 'Ubuntu',
            expiresAt: 1796839200000
          }
        }}
        updateRequired={false}
        variant="row"
        onSignIn={noop}
        onCancel={noop}
        onCopyLink={noop}
      />
    </div>
  )
})

export const rowFailedLongHost = defineFixture({
  width: WIDTH,
  render: () => (
    <div className="p-4">
      <WslHostOrcaAccountNoticeView
        hostName="Ubuntu-24.04-Corporate-Engineering-Workstation"
        account={{ state: 'signed-out', storage: { kind: 'os-keychain' } }}
        signIn={{
          phase: 'failed',
          error: 'The server sent a sign-in link for another site, so it wasn’t opened.'
        }}
        updateRequired={false}
        variant="row"
        onSignIn={noop}
        onCancel={noop}
        onCopyLink={noop}
      />
    </div>
  )
})

export const rowUpdateRequired = defineFixture({
  width: WIDTH,
  render: () => (
    <div className="p-4">
      <WslHostOrcaAccountNoticeView
        hostName="Ubuntu"
        account={{ state: 'signed-out', storage: { kind: 'os-keychain' } }}
        signIn={{ phase: 'idle' }}
        updateRequired
        variant="row"
        onSignIn={noop}
        onCancel={noop}
        onCopyLink={noop}
      />
    </div>
  )
})

export const rowCantSave = defineFixture({
  width: WIDTH,
  render: () => (
    <div className="p-4">
      <WslHostOrcaAccountNoticeView
        hostName="Ubuntu"
        account={{
          state: 'signed-out',
          storage: { kind: 'refused', reason: 'no keychain service is running in this distro' }
        }}
        signIn={{ phase: 'idle' }}
        updateRequired={false}
        variant="row"
        onSignIn={noop}
        onCancel={noop}
        onCopyLink={noop}
      />
    </div>
  )
})

export const mobileCardExpired = defineFixture({
  width: WIDTH,
  render: () => (
    <div className="p-4">
      <WslHostOrcaAccountNoticeView
        hostName="Ubuntu-24.04"
        account={{ state: 'reconnect-required', storage: { kind: 'os-keychain' } }}
        signIn={{ phase: 'idle' }}
        updateRequired={false}
        variant="card"
        onSignIn={noop}
        onCancel={noop}
        onCopyLink={noop}
      />
    </div>
  )
})
