import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { WslDistroStoppedCard } from './WslDistroStoppedCard'

const card = (startFailed: boolean, width: number) =>
  defineFixture({
    width,
    render: () => (
      <div className="relative h-32 bg-background">
        <WslDistroStoppedCard
          distro="Ubuntu-24.04"
          startFailed={startFailed}
          onStart={() => {}}
          data={{}}
        />
      </div>
    )
  })

export const stopped = card(false, 640)
export const startFailed = card(true, 640)
export const startFailedNarrow = card(true, 300)
