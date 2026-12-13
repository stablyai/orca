import { defineFixture } from '../../component-fixtures/component-fixture'
import { RuntimeHostAccessForm } from './RuntimeHostAccessForm'
import type { RuntimeHostAccessFailure } from './RuntimeHostAccessFailureAlert'

function toBase64Url(payload: Record<string, unknown>): string {
  return btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const SAMPLE_KEY = btoa('0123456789abcdef0123456789abcdef')

const VALID_SAMPLE_LINK = `orca://pair?code=${toBase64Url({
  v: 2,
  endpoint: 'ws://192.168.1.25:41000/runtime',
  deviceToken: 'sample-token',
  publicKeyB64: SAMPLE_KEY,
  scope: 'runtime'
})}`

const EXPIRED_MOBILE_LINK = `orca://pair?code=${toBase64Url({
  v: 2,
  endpoint: 'ws://192.168.1.25:41000/runtime',
  deviceToken: 'sample-token',
  publicKeyB64: SAMPLE_KEY,
  scope: 'mobile',
  relay: {
    v: 1,
    directorUrl: 'https://relay.example.com',
    cellUrl: 'https://cell.example.com',
    assignmentEpoch: 1,
    relayHostId: 'AAAAAAAAAAAAAAAA',
    inviteToken: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    e2eeFraming: 2,
    inviteExpiresAt: 1_700_000_000_000
  }
})}`

function formFixture(accessLink: string, failure: RuntimeHostAccessFailure | null = null) {
  return defineFixture({
    width: 460,
    render: () => (
      <div className="p-4">
        <RuntimeHostAccessForm
          name=""
          accessLink={accessLink}
          busy={false}
          failure={failure}
          onNameChange={() => {}}
          onAccessLinkChange={() => {}}
          onCancel={() => {}}
          onSubmit={() => {}}
        />
      </div>
    )
  })
}

export const quotedLink = formFixture(`'${VALID_SAMPLE_LINK}'`)
export const truncatedLink = formFixture('orca://pair?code=eyJ2IjoyLCJlbmR')
export const whitespaceInCode = formFixture(
  `${VALID_SAMPLE_LINK.slice(0, 32)} ${VALID_SAMPLE_LINK.slice(32)}`
)
export const expiredMobileLink = formFixture(EXPIRED_MOBILE_LINK)

const LONG_ENDPOINT_LINK = `orca://pair?code=${toBase64Url({
  v: 2,
  endpoint: 'wss://orcaruntimemachinewithaverylongsinglelabelhostname1234567890:41000/runtime',
  deviceToken: 'fixture-token',
  publicKeyB64: SAMPLE_KEY,
  scope: 'runtime'
})}`

// A long custom hostname has no spaces; the destination and the failure copy must wrap.
export const longCustomHostname = formFixture(LONG_ENDPOINT_LINK)
export const longCustomHostnameFailure = formFixture(LONG_ENDPOINT_LINK, {
  kind: 'host-unreachable',
  message: 'The host could not be reached.'
})
