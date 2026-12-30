import type { ReactElement } from 'react'
import { ArrowLeftRight, Columns2, EyeOff, Settings, SlidersHorizontal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import type { SidebarSection } from '../../../../shared/sidebar-section-order'
import { isSidebarSectionOffered } from './sidebar-section-visibility'
import { openSidebarSectionsSettings, useSidebarSectionControls } from './sidebar-section-controls'

function useSectionMenuControls() {
  return useSidebarSectionControls(useAppStoreKey('settings'), appStoreActions.updateSettings)
}

function HeaderItems({ section }: { section: SidebarSection }) {
  const t = useTranslate()
  const control = useSectionMenuControls()[section]
  return (
    <>
      <ContextMenuItem disabled={control.disabled} onSelect={() => control.onChange(false)}>
        <EyeOff />
        {t('settings.sidebarSections.hide', 'Hide this section')}
      </ContextMenuItem>
      <ContextMenuItem onSelect={openSidebarSectionsSettings}>
        <SlidersHorizontal />
        {t('settings.sidebarSections.customize', 'Customize sidebar')}
      </ContextMenuItem>
    </>
  )
}

export function SidebarSectionContextMenu({
  section,
  children
}: {
  section: SidebarSection | undefined
  children: ReactElement
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger disabled={!section} asChild>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>{section && <HeaderItems section={section} />}</ContextMenuContent>
    </ContextMenu>
  )
}

function SidebarSectionItems({ quietIcons = false }: { quietIcons?: boolean }) {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const controls = useSectionMenuControls()
  const botsColumn = useAppStoreKey('sidebarBotsColumn')
  const quietIconClass = 'size-[15px] stroke-[1.5] text-muted-foreground opacity-60'
  const itemIconClass = quietIcons ? quietIconClass : 'size-4 text-muted-foreground'
  return (
    <>
      <DropdownMenuLabel>
        {t('settings.sidebarSections.title', 'Sidebar sections')}
      </DropdownMenuLabel>
      {Object.entries(controls)
        .filter(([id]) => isSidebarSectionOffered(settings, id))
        .map(([id, control]) => (
          <DropdownMenuCheckboxItem
            key={id}
            checked={control.checked}
            disabled={control.disabled}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={control.onChange}
          >
            <control.icon
              className={quietIcons ? quietIconClass : 'size-4 text-muted-foreground'}
            />
            {control.label}
          </DropdownMenuCheckboxItem>
        ))}
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem
        checked={botsColumn && controls.bots.checked}
        // Needs Bots shown, and another section to sit beside it.
        disabled={
          !controls.bots.checked || (!controls.projects.checked && !controls.threads.checked)
        }
        onSelect={(event) => event.preventDefault()}
        onCheckedChange={appStoreActions.setSidebarBotsColumn}
      >
        <Columns2 className={itemIconClass} />
        {t('settings.sidebarSections.botsColumn', 'Bots in its own column')}
      </DropdownMenuCheckboxItem>
      {botsColumn && controls.bots.checked ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            appStoreActions.swapSidebarSections('bots', 'projects')
          }}
        >
          <ArrowLeftRight className={itemIconClass} />
          {t('settings.sidebarSections.swapColumns', 'Swap columns')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={openSidebarSectionsSettings}>
        <Settings className={quietIcons ? quietIconClass : 'size-4'} />
        {t('settings.sidebarSections.open', 'Sidebar settings')}
      </DropdownMenuItem>
    </>
  )
}

export function SidebarSectionsSubmenu({ quietIcons = false }: { quietIcons?: boolean }) {
  const t = useTranslate()
  if (!isMainWindow()) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <SlidersHorizontal />
          {t('settings.sidebarSections.customize', 'Customize sidebar')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent density="comfortable">
          <SidebarSectionItems quietIcons={quietIcons} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}
