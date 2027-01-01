import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { translate } from '@/i18n/i18n'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { BotGroupManagementTab } from './BotGroupManagementTab'

export type GroupView = 'home' | 'management'

export function isGroupView(value: string): value is GroupView {
  return value === 'home' || value === 'management'
}

export function GroupViewTabs({
  value,
  onChange
}: {
  value: GroupView
  onChange: (value: GroupView) => void
}): React.JSX.Element {
  return (
    <Tabs value={value} onValueChange={(next) => isGroupView(next) && onChange(next)}>
      <div className="h-9 border-b border-border px-2">
        <TabsList variant="line" size="header">
          <TabsTrigger value="home">{translate('bots.tabs.homeTitle', 'Home')}</TabsTrigger>
          <TabsTrigger value="management">
            {translate('bots.groups.managementTab', 'Management')}
          </TabsTrigger>
        </TabsList>
      </div>
    </Tabs>
  )
}

export function GroupManagementOverlay({
  visible,
  group,
  onGroupChanged
}: {
  visible: boolean
  group: BotGroup | undefined
  onGroupChanged: (group: BotGroup) => void
}): React.JSX.Element | null {
  if (!visible || !group) {
    return null
  }
  return (
    <div className="absolute inset-x-0 bottom-0 top-9 z-10 flex min-h-0 flex-col bg-background">
      <BotGroupManagementTab group={group} onGroupChanged={onGroupChanged} />
    </div>
  )
}
