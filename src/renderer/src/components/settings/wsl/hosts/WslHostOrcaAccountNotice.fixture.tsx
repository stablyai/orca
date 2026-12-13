import { TerminalSquare } from 'lucide-react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { TooltipProvider } from '../../../ui/tooltip'
import { ServerListRow, ServerRowChip } from '../../host-rows/ServerListRow'
import {
  WslHostsSignedOutMobileNoticeView,
  type WslHostMobileAccountRowItem
} from '../../../mobile/WslHostsSignedOutMobileNotice'
import { WslHostConnectOnLaunchSwitch } from './WslHostConnectOnLaunchSwitch'
import { WslHostOrcaAccountNoticeView } from './WslHostOrcaAccountNotice'

const noop = (): void => {}
const KEYCHAIN = { kind: 'os-keychain' as const }
const SIGNED_OUT = { state: 'signed-out' as const, storage: KEYCHAIN }
const EXPIRED = { state: 'reconnect-required' as const, storage: KEYCHAIN }
const IDLE = { phase: 'idle' as const }
const WAITING = {
  phase: 'waiting' as const,
  prompt: {
    kind: 'approve-in-browser' as const,
    verificationUrl: 'https://login.onorca.dev/device?code=WXYZ-4821',
    userCode: 'WXYZ-4821',
    machineLabel: 'Ubuntu',
    expiresAt: 1796839200000
  }
}
const ACTIONS = { onSignIn: noop, onCancel: noop, onCopyLink: noop }
const m = (
  id: string,
  hostName: string,
  extra?: Partial<WslHostMobileAccountRowItem>
): WslHostMobileAccountRowItem => ({
  id,
  hostName,
  account: SIGNED_OUT,
  signIn: IDLE,
  updateRequired: false,
  ...ACTIONS,
  ...extra
})

export const rowStates = defineFixture({
  width: 620,
  render: () => (
    <TooltipProvider>
      <div className="p-4">
        <div className="divide-y divide-border rounded-lg border border-border bg-card">
          {[
            { name: 'Ubuntu', account: SIGNED_OUT, signIn: IDLE },
            { name: 'Debian', account: SIGNED_OUT, signIn: WAITING },
            {
              name: 'Ubuntu-24.04',
              account: EXPIRED,
              signIn: {
                phase: 'failed' as const,
                error: 'The server sent a sign-in link for another site, so it wasn’t opened.'
              }
            }
          ].map(({ name, account, signIn }) => (
            <ServerListRow
              key={name}
              name={name}
              icon={<TerminalSquare className="size-4" />}
              chips={<ServerRowChip>WSL</ServerRowChip>}
              meta={<span className="truncate">WSL distro · {name}</span>}
              status={{ label: 'Connected', tone: 'success' }}
              footer={
                <>
                  <WslHostConnectOnLaunchSwitch checked disabled={false} onCheckedChange={noop} />
                  <WslHostOrcaAccountNoticeView
                    account={account}
                    signIn={signIn}
                    updateRequired={false}
                    {...ACTIONS}
                  />
                </>
              }
            />
          ))}
        </div>
      </div>
    </TooltipProvider>
  )
})

export const mobileGroupedStates = defineFixture({
  width: 620,
  render: () => (
    <div className="space-y-4 p-4">
      <WslHostsSignedOutMobileNoticeView items={[m('1', 'Ubuntu')]} />
      <WslHostsSignedOutMobileNoticeView
        items={[m('2', 'Ubuntu'), m('3', 'Debian', { account: EXPIRED })]}
      />
      <WslHostsSignedOutMobileNoticeView
        items={[
          m('4', 'Ubuntu', { signIn: WAITING }),
          m('5', 'Ubuntu-24.04-Work', {
            account: EXPIRED,
            signIn: { phase: 'failed', error: 'Couldn’t open your browser. Try again.' }
          })
        ]}
      />
    </div>
  )
})
