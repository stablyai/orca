// Settings › Account, signed in to Orca Cloud: the two rows that open the web console, Team & admin and
// Developer access (Orca API keys and connected apps). settings/accounts/orca/AccountDeveloperAccessRow.
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AccountDeveloperAccessRowView } from './AccountDeveloperAccessRow'
import { AccountTeamAdminRowView } from './AccountTeamAdminRow'

const noop = (): void => {}

export const withTeamAdmin = defineFixture({
  width: 760,
  render: () => (
    <div className="space-y-5 bg-background px-8 py-6">
      <AccountTeamAdminRowView busy={false} onOpen={noop} />
      <AccountDeveloperAccessRowView busy={false} onOpen={noop} />
    </div>
  )
})
