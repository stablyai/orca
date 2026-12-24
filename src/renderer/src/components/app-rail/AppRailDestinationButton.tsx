// One rail page's button. Bots also carries how many bots wait on the owner (BotsRailBadge).
import React, { useId } from 'react'
import type { AppRailDestinationId } from './app-rail-layout'
import { AppRailButton, RailItem } from './AppRailButton'
import { BotsRailBadge } from './BotsRailBadge'

export function AppRailDestinationButton({
  id,
  label,
  icon,
  active,
  tabStop,
  onClick
}: {
  id: AppRailDestinationId
  label: string
  icon: React.ReactNode
  active: boolean
  tabStop: boolean
  onClick: () => void
}): React.JSX.Element {
  const badgeId = useId()
  const counted = id === 'bots'
  return (
    <RailItem tooltip={label}>
      <AppRailButton
        itemId={id}
        className={counted ? 'relative' : undefined}
        icon={
          counted ? (
            <>
              {icon}
              <BotsRailBadge id={badgeId} />
            </>
          ) : (
            icon
          )
        }
        label={label}
        active={active}
        // The button's name stays its page's; the badge's text describes it while it shows.
        aria-describedby={counted ? badgeId : undefined}
        tabStop={tabStop}
        onClick={onClick}
      />
    </RailItem>
  )
}
