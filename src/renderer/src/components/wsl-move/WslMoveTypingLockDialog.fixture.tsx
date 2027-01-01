import { defineFixture } from '../../component-fixtures/component-fixture'
import { WslMoveTypingLockNotice } from './WslMoveTypingLockDialog'

export const locked = defineFixture({
  width: 480,
  render: () => (
    <div className="h-64">
      <WslMoveTypingLockNotice reason="move" />
    </div>
  )
})
