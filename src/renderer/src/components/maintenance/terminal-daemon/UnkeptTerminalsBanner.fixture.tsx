import { defineFixture } from '../../../component-fixtures/component-fixture'
import { UnkeptTerminalsBanner } from './UnkeptTerminalsBanner'

function bannerFixture(width: number) {
  return defineFixture({
    width,
    setup: () => {
      Object.assign(window.api.pty.management, {
        unkeptTerminals: () => Promise.resolve({ unkept: true })
      })
    },
    render: () => (
      <div className="bg-worktree-sidebar pt-2">
        <UnkeptTerminalsBanner />
      </div>
    )
  })
}

export const warning = bannerFixture(280)

export const narrow = bannerFixture(220)
