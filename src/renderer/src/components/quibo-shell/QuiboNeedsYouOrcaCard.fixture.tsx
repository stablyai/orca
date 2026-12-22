import { defineFixture } from '../../component-fixtures/component-fixture'
import { QuiboNeedsYouOrcaCard } from './QuiboNeedsYouOrcaCard'

const gate = {
  gateId: 'gate-1',
  orgId: 'acme',
  ticketKey: 'ACME-12',
  kind: 'merge',
  summary: 'Add <export> button',
  slackMirrorEnabled: true
} as const

export const actionable = defineFixture({
  width: 480,
  render: () => <QuiboNeedsYouOrcaCard gate={gate} isOwner signedApprovalId="approval-1" />
})

export const inAppOnly = defineFixture({
  width: 480,
  render: () => (
    <QuiboNeedsYouOrcaCard
      gate={{ ...gate, kind: 'spec', slackMirrorEnabled: false }}
      isOwner={false}
    />
  )
})
