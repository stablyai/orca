import { translate } from '@/i18n/i18n'
import { resolveModifierRouting } from '@/lib/browser/navigation/http-link-modifier-routing'
import { useAppStoreKey } from '@/store/use-app-store-keys'

type PortLinkSettings =
  | { openLinksInApp?: boolean; openLinksInAppModifierInverts?: boolean }
  | null
  | undefined

export function shouldOpenWorkspacePortInOrcaBrowser(
  settings: { openLinksInApp?: boolean } | null | undefined
): boolean {
  return settings?.openLinksInApp === true
}

function modifierClickOpensPortInOrca(settings: PortLinkSettings): boolean {
  return resolveModifierRouting(
    true,
    shouldOpenWorkspacePortInOrcaBrowser(settings),
    settings?.openLinksInAppModifierInverts === true
  ).wantsOrca
}

function isMacShortcutPlatform(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
}

export function getPortSystemBrowserHint(isMac: boolean = isMacShortcutPlatform()): string {
  return translate(
    'auto.lib.workspacePortBrowserOpen.systemBrowserHint',
    '{{shortcut}}+click to open in the system browser',
    { shortcut: isMac ? '⇧⌘' : '⇧+Ctrl' }
  )
}

/** Omits the system-browser hint when that modifier click opens Orca instead. */
export function usePortOpenBrowserTooltipLabel(openLabel: string): string {
  const modifierOpensOrca = useAppStoreKey('settings', modifierClickOpensPortInOrca)
  return modifierOpensOrca
    ? openLabel
    : translate('auto.lib.workspacePortBrowserOpen.tooltip', '{{label}}. {{hint}}', {
        label: openLabel,
        hint: getPortSystemBrowserHint()
      })
}

type PortOpenClickEvent = Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>

export function resolvePortOpenInOrcaBrowser({
  settings,
  event,
  isMac
}: {
  settings: PortLinkSettings
  event?: PortOpenClickEvent | null
  isMac: boolean
}): boolean {
  // Keyboard/context-menu opens without pointer events retain saved settings; Shift+Cmd/Ctrl follows the Hold Shift setting.
  if (!event?.shiftKey || !(isMac ? event.metaKey : event.ctrlKey)) {
    return shouldOpenWorkspacePortInOrcaBrowser(settings)
  }
  return modifierClickOpensPortInOrca(settings)
}
