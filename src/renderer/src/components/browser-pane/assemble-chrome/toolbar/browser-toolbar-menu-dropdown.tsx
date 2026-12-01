import {
  Ellipsis,
  ExternalLink,
  History,
  Monitor,
  AppWindow,
  RotateCcw,
  Search,
  Settings,
  SquareCode
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { formatOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import type { BrowserViewportPresetId } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../../../../../shared/browser/site-settings/browser-site-display'
import type { BrowserPageZoomDirection } from '../../../../../../shared/browser/site-settings/browser-page-zoom'
import { BROWSER_VIEWPORT_PRESETS } from '../../../../../../shared/browser/guest-lifecycle/browser-viewport-presets'
import { browserViewportPresetLabel } from '../viewport/browser-viewport-preset-label'
import { useTranslate } from '@/i18n/use-translate'
import type { BrowserChromeOverflowMenuProps } from './browser-chrome-toolbar'
import {
  BrowserToolbarAppearanceSub,
  BrowserToolbarZoomRow
} from './browser-toolbar-page-display-items'
import {
  BrowserToolbarProfileSub,
  type BrowserToolbarProfileSubProps
} from '../profile-routing/browser-toolbar-profile-sub'
import {
  BrowserToolbarImportCookiesItem,
  type BrowserToolbarImportCookiesProps
} from '../profile-routing/browser-toolbar-import-cookies-item'
import { BrowserCookieImportPicker } from '../profile-routing/browser-cookie-import-picker'

/** Page actions that used to be toolbar buttons or hidden behind a right-click on Reload. */
export type BrowserToolbarPageActions = {
  /** Null hides the item where the page's host can't run it. */
  onFind: (() => void) | null
  onHardReload: (() => void) | null
  onOpenDevTools: (() => void) | null
  /** Null when the page has no address another browser could open. */
  onOpenExternal: (() => void) | null
  /** Null hides the item where the page cannot move to its own window. */
  onOpenInSeparateWindow: (() => void) | null
  /** "Open on this computer" / "Open on {host}" for a server's page; absent on local pages. */
  deviceMoveItem?: React.ReactNode
}

type BrowserToolbarMenuDropdownProps = {
  extensionDiscoveryTarget: boolean
  browserPageId: string
  menuOpen: boolean
  onMenuOpenChange: (open: boolean) => void
  /** The page's host's profiles; null where that host can't switch this page. */
  profile: BrowserToolbarProfileSubProps | null
  /** Null on streamed pages, whose jar is the server's and takes no import from this desktop. */
  cookieImport: BrowserToolbarImportCookiesProps | null
  pageActions: BrowserToolbarPageActions
  /** The Extensions › submenu; null where the page's session runs no extensions. */
  extensionsSub: React.ReactNode
  viewportPresetId: BrowserViewportPresetId | null
  /** Null hides Viewport Size where the page's host can't resize it. */
  onApplyViewportPreset: ((nextId: BrowserViewportPresetId | null) => void) | null
  siteDisplay: BrowserPageSiteDisplay | null
  /** Null hides Zoom and Appearance where the page's host can't report its site settings. */
  onZoomPage: ((direction: BrowserPageZoomDirection) => void) | null
  onSetSiteColorScheme: ((colorScheme: BrowserSiteColorScheme | null) => void) | null
  overflow: BrowserChromeOverflowMenuProps
}

export function BrowserToolbarMenuDropdown({
  extensionDiscoveryTarget,
  browserPageId,
  menuOpen,
  onMenuOpenChange,
  profile,
  cookieImport,
  pageActions,
  extensionsSub,
  viewportPresetId,
  onApplyViewportPreset,
  siteDisplay,
  onZoomPage,
  onSetSiteColorScheme,
  overflow
}: BrowserToolbarMenuDropdownProps): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStore((s) => s.keybindings)
  const historyShortcut = formatOptionalShortcutLabel('browser.showHistory', keybindings)
  const findShortcut = formatOptionalShortcutLabel('browser.find', keybindings)
  const hardReloadShortcut = formatOptionalShortcutLabel('browser.hardReload', keybindings)
  const menuLabel = t('auto.components.browser.pane.BrowserToolbarMenu.7b838540c7', 'Browser menu')
  const { onFind } = pageActions
  const hasPageDisplayItems = Boolean(
    onFind || onZoomPage || onApplyViewportPreset || onSetSiteColorScheme
  )
  return (
    <>
      <DropdownMenu modal={false} open={menuOpen} onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={overflow.triggerRef}
            size="icon-xs"
            variant="muted-field-icon"
            title={menuLabel}
            aria-label={menuLabel}
            data-contextual-tour-target={
              extensionsSub && extensionDiscoveryTarget ? 'browser-extensions-control' : undefined
            }
            data-browser-profile-id={profile?.effectiveProfileId}
          >
            <Ellipsis className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-60"
          data-browser-page-menu-id={browserPageId}
          onCloseAutoFocus={overflow.onMenuCloseAutoFocus}
        >
          {/* Logins first: without cookies or the right profile, most sites are unusable. */}
          {cookieImport ? (
            <BrowserToolbarImportCookiesItem
              {...cookieImport}
              deferUntilClose={overflow.deferUntilClose}
            />
          ) : null}
          {profile ? <BrowserToolbarProfileSub {...profile} /> : null}
          {cookieImport || profile ? <DropdownMenuSeparator /> : null}
          {overflow.annotateToolItems}
          {hasPageDisplayItems ? <DropdownMenuSeparator /> : null}
          {onFind ? (
            <DropdownMenuItem
              // Why deferred: focus returning to the ⋯ trigger would pull it out of the find field.
              onSelect={() => overflow.deferUntilClose(onFind)}
            >
              <Search className="size-3.5" />
              {t('browser.toolbar.findOnPage', 'Find on page')}
              {findShortcut ? <DropdownMenuShortcut>{findShortcut}</DropdownMenuShortcut> : null}
            </DropdownMenuItem>
          ) : null}
          {onZoomPage ? <BrowserToolbarZoomRow display={siteDisplay} onZoom={onZoomPage} /> : null}
          {onApplyViewportPreset ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Monitor className="size-3.5" />
                {t('auto.components.browser.pane.BrowserToolbarMenu.e5d31de1a9', 'Viewport Size')}
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent data-browser-page-menu-id={browserPageId}>
                  {/* Use radio semantics for viewport selection; encode null as default because Radix values must be strings. */}
                  <DropdownMenuRadioGroup
                    value={viewportPresetId ?? 'default'}
                    onValueChange={(v) =>
                      onApplyViewportPreset(v === 'default' ? null : (v as BrowserViewportPresetId))
                    }
                  >
                    <DropdownMenuRadioItem value="default">
                      {t('auto.components.browser.pane.BrowserToolbarMenu.ed8f54509d', 'Default')}
                    </DropdownMenuRadioItem>
                    <DropdownMenuSeparator />
                    {BROWSER_VIEWPORT_PRESETS.map((preset) => (
                      <DropdownMenuRadioItem key={preset.id} value={preset.id}>
                        <span className="truncate">{browserViewportPresetLabel(preset, t)}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          ) : null}
          {onSetSiteColorScheme ? (
            <BrowserToolbarAppearanceSub
              browserPageId={browserPageId}
              display={siteDisplay}
              onSetColorScheme={onSetSiteColorScheme}
            />
          ) : null}

          <DropdownMenuSeparator />

          {pageActions.onHardReload ? (
            <DropdownMenuItem onSelect={pageActions.onHardReload}>
              <RotateCcw className="size-3.5" />
              {t('auto.components.browser.pane.BrowserPane.a1f3c2e4b5', 'Hard Reload')}
              {hardReloadShortcut ? (
                <DropdownMenuShortcut>{hardReloadShortcut}</DropdownMenuShortcut>
              ) : null}
            </DropdownMenuItem>
          ) : null}
          {pageActions.onOpenDevTools ? (
            <DropdownMenuItem onSelect={pageActions.onOpenDevTools}>
              <SquareCode className="size-3.5" />
              {t('auto.components.browser.pane.BrowserPane.ec75d0c412', 'Open browser devtools')}
            </DropdownMenuItem>
          ) : null}
          {pageActions.deviceMoveItem}
          {pageActions.onOpenInSeparateWindow ? (
            <DropdownMenuItem onSelect={pageActions.onOpenInSeparateWindow}>
              <AppWindow className="size-3.5" />
              {t('browser.popout.openInWindow', 'Open in separate window')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            disabled={!pageActions.onOpenExternal}
            onSelect={() => pageActions.onOpenExternal?.()}
          >
            <ExternalLink className="size-3.5" />
            {t('auto.components.browser.pane.BrowserPane.0f41bf80c7', 'Open in default browser')}
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          {extensionsSub}
          {extensionsSub ? <DropdownMenuSeparator /> : null}

          <DropdownMenuItem
            // Why deferred: focus returning to the ⋯ trigger would otherwise close the dialog at once.
            onSelect={() =>
              overflow.deferUntilClose(() =>
                useAppStore.getState().setBrowserHistoryPageId(browserPageId)
              )
            }
          >
            <History className="size-3.5" />
            {t('browser.history.menuItem', 'History')}
            {historyShortcut ? (
              <DropdownMenuShortcut>{historyShortcut}</DropdownMenuShortcut>
            ) : null}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              useAppStore.getState().openSettingsTarget({ pane: 'browser', repoId: null })
              useAppStore.getState().openSettingsPage()
            }}
          >
            <Settings className="size-3.5" />
            {t('auto.components.browser.pane.BrowserToolbarMenu.a771c2b6c8', 'Browser Settings…')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {cookieImport ? (
        <BrowserCookieImportPicker
          open={cookieImport.pickerOpen}
          onOpenChange={cookieImport.onPickerOpenChange}
          anchorRef={overflow.triggerRef}
          browserPageId={cookieImport.browserPageId}
          detectedBrowsers={cookieImport.detectedBrowsers}
          detectedBrowsersLoaded={cookieImport.detectedBrowsersLoaded}
          pageRoute={cookieImport.pageRoute}
          onImportFromBrowser={cookieImport.onImportFromBrowser}
          onImportFromFile={cookieImport.onImportFromFile}
        />
      ) : null}
    </>
  )
}
