import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TerminalAttentionDeprecatedToast } from './TerminalAttentionDeprecatedToast'

const noop = (): void => {}

export const notice = defineFixture({
  width: 448,
  render: () => <TerminalAttentionDeprecatedToast onGotIt={noop} />
})

export const narrowWindow = defineFixture({
  width: 300,
  render: () => <TerminalAttentionDeprecatedToast onGotIt={noop} />
})
