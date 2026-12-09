// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useHomeTabHost } from './home-tab-host'

function host(id: string): HostProfile {
  return {
    id,
    name: id,
    endpoint: `ws://${id}`,
    deviceToken: 'token',
    publicKeyB64: 'key',
    lastConnected: 0
  }
}

const win = host('win')
const mac = host('mac')

/** The desktop the tab shows after each change to the connected desktops, most recent first. */
function shownAcross(connectedSteps: HostProfile[][]): (string | undefined)[] {
  const root = createRoot(document.createElement('div'))
  let shown: string | undefined
  function Probe(props: { preferred: HostProfile[] }) {
    shown = useHomeTabHost([win, mac], props.preferred).host?.id
    return null
  }
  const ids = connectedSteps.map((preferred) => {
    act(() => root.render(createElement(Probe, { preferred })))
    return shown
  })
  act(() => root.unmount())
  return ids
}

describe('useHomeTabHost', () => {
  it('stays on the shown desktop while it restarts', () => {
    expect(shownAcross([[win, mac], [mac], [win, mac]])).toEqual(['win', 'win', 'win'])
  })

  it('keeps an offline desktop shown first when another connects before it', () => {
    expect(shownAcross([[], [mac], [win, mac]])).toEqual(['win', 'win', 'win'])
  })
})
