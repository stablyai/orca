import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { WslDistroStoppedCard } from './WslDistroStoppedCard'
import { WslHostStartingCard } from './WslHostStartingCard'

/** The three cards of a stopped distro, in a pane of this width. */
const cards = (width: number) =>
  defineFixture({
    width,
    render: () => (
      <div className="bg-background">
        {[false, true].map((startFailed) => (
          <div key={String(startFailed)} className="relative h-60">
            <WslDistroStoppedCard
              distro="Ubuntu-24.04"
              startFailed={startFailed}
              onStart={() => {}}
              data={{}}
            />
          </div>
        ))}
        <div className="relative h-32">
          <WslHostStartingCard distro="Ubuntu-24.04" />
        </div>
      </div>
    )
  })

// The narrowest is a pane of two side by side in a 1024 px wide window.
export const narrowest = cards(174)
export const narrow = cards(300)
export const wide = cards(600)
