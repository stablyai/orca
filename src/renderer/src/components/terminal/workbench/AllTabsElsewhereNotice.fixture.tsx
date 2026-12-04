import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AllTabsElsewhereNoticeView } from './AllTabsElsewhereNotice'

export const allTabsOut = defineFixture({
  width: 720,
  render: () => (
    <div className="relative" style={{ height: 360 }}>
      <AllTabsElsewhereNoticeView
        windowLabel="Window 4"
        movingBack={false}
        onShowWindow={() => undefined}
        onMoveBack={() => undefined}
      />
    </div>
  )
})
