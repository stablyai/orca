import { Layers } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  APP_RAIL_ICON_SIZE,
  APP_RAIL_ICON_STROKE_WIDTH,
  AppRailButton,
  RailItem
} from './AppRailButton'
import { WORKSPACE_LIST_REGION_ID } from './app-rail-layout'

export function WorkspacesRailButton(props: {
  active: boolean
  listShowsWorkspaces: boolean
  listVisible: boolean
  listRegionPresent: boolean
  tabStop: boolean
  onClick: () => void
}): React.JSX.Element {
  const { active, listShowsWorkspaces, listVisible, listRegionPresent, tabStop } = props
  const t = useTranslate()
  const label = t('appRail.workspaces', 'Workspaces')
  return (
    <RailItem tooltip={label}>
      <AppRailButton
        itemId="workspaces"
        icon={
          <Layers size={APP_RAIL_ICON_SIZE} strokeWidth={APP_RAIL_ICON_STROKE_WIDTH} aria-hidden />
        }
        label={label}
        active={active}
        // Expansion describes only the content actually in the list column.
        aria-expanded={listShowsWorkspaces ? listVisible : undefined}
        aria-controls={
          listShowsWorkspaces && listRegionPresent ? WORKSPACE_LIST_REGION_ID : undefined
        }
        tabStop={tabStop}
        onClick={props.onClick}
      />
    </RailItem>
  )
}
