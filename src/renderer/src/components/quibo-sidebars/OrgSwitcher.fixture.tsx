import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ContextSidebar } from './ContextSidebar'
import { OrgSwitcher } from './OrgSwitcher'

const ORGS = {
  names: ['Northwind Studio', 'Acme Robotics', 'Sample Co'],
  active: 'Northwind Studio',
  onSwitch: () => {},
  onAddOrg: () => {}
}

function Frame({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="flex h-[420px] bg-background">{children}</div>
}

export const closed = defineFixture({
  width: 240,
  render: () => (
    <Frame>
      <ContextSidebar kind="factory" organisations={ORGS} />
    </Frame>
  )
})

export const open = defineFixture({
  width: 320,
  interact: (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>('[data-slot="org-switcher"]')
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
  },
  render: () => (
    <Frame>
      <ContextSidebar kind="factory" organisations={ORGS} />
    </Frame>
  )
})

export const realOrgs = defineFixture({
  width: 240,
  render: () => (
    <Frame>
      <OrgSwitcher
        names={ORGS.names}
        active="Acme Robotics"
        onSwitch={() => {}}
        onAddOrg={() => {}}
      />
    </Frame>
  )
})

export const noOrgs = defineFixture({
  width: 240,
  render: () => (
    <Frame>
      <OrgSwitcher names={[]} active="Default org" onSwitch={() => {}} onAddOrg={() => {}} />
    </Frame>
  )
})
