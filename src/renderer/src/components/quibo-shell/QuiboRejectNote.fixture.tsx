import { defineFixture } from '../../component-fixtures/component-fixture'
import { QuiboRejectNote } from './QuiboRejectNote'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'

export const empty = defineFixture({
  width: 560,
  render: () => (
    <div style={QUIBO_SHELL_THEME_VARS} className="dark bg-[#131316] p-4 text-[#ececef]">
      <QuiboRejectNote disabled={false} onReject={() => {}} onCancel={() => {}} />
    </div>
  )
})
