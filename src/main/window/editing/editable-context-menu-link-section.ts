import { clipboard } from 'electron'
import {
  richMarkdownContextMenuCommandChannel,
  type RichMarkdownContextMenuCommandPayload,
  type RichMarkdownContextMenuLinkTarget
} from '../../../shared/editor/markdown/rich-markdown-context-menu'
import {
  parseHttpUrl,
  resolveInstalledBrowserName,
  type InstalledBrowser
} from '../../../shared/shell/opening/external-browser-types'
import { readInstalledBrowserSnapshot } from '../../external-browsers/installed-browser-catalog'
import { readConfiguredExternalBrowserId } from '../../external-browsers/open-external-url'
import { translateMain } from '../../i18n/main-i18n'

/** A right-clicked rich-editor web link the renderer confirmed it can route. */
export type EditableContextMenuLink = {
  url: string
  canOpenInOrca: boolean
  browsers: readonly InstalledBrowser[]
  /** The configured external browser's name; null means the OS default. */
  externalDefaultName: string | null
}

function parseLinkTarget(value: unknown): RichMarkdownContextMenuLinkTarget | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const x: unknown = Reflect.get(value, 'x')
  const y: unknown = Reflect.get(value, 'y')
  const canOpenInOrca: unknown = Reflect.get(value, 'canOpenInOrca')
  return typeof x === 'number' &&
    Number.isFinite(x) &&
    typeof y === 'number' &&
    Number.isFinite(y) &&
    typeof canOpenInOrca === 'boolean'
    ? { x, y, canOpenInOrca }
    : null
}

/** The link only when the renderer reported this exact right-click; the native menu never waits on a scan. */
export function resolveEditableContextMenuLink(
  params: Pick<Electron.ContextMenuParams, 'x' | 'y' | 'isEditable' | 'linkURL'>,
  rawTarget: unknown
): EditableContextMenuLink | undefined {
  const target = parseLinkTarget(rawTarget)
  const url = parseHttpUrl(params.linkURL)
  if (!target || !url || !params.isEditable || target.x !== params.x || target.y !== params.y) {
    return undefined
  }
  const browsers = readInstalledBrowserSnapshot()
  return {
    url,
    canOpenInOrca: target.canOpenInOrca,
    browsers,
    externalDefaultName: resolveInstalledBrowserName(readConfiguredExternalBrowserId(), browsers)
  }
}

function openInLabel(browser: string): string {
  return translateMain('components.linkActions.openInBrowser', 'Open in {{browser}}', { browser })
}

/** Mirrors the renderer's link menu; opens go back to the renderer, which routes by the link's owner. */
export function buildEditableContextMenuLinkSection(
  link: EditableContextMenuLink,
  webContents: Pick<Electron.WebContents, 'send'>,
  point: { x: number; y: number }
): Electron.MenuItemConstructorOptions[] {
  const send = (
    command: 'open-link-in-orca-browser' | 'open-link-externally',
    browserId?: string
  ): void => {
    const payload: RichMarkdownContextMenuCommandPayload = {
      command,
      ...point,
      ...(browserId ? { browserId } : {})
    }
    webContents.send(richMarkdownContextMenuCommandChannel, payload)
  }
  const template: Electron.MenuItemConstructorOptions[] = []
  if (link.canOpenInOrca) {
    template.push({
      label: openInLabel(
        translateMain(
          'auto.components.terminal.pane.TerminalLinkActionPopover.orcaBrowser',
          'Orca Browser'
        )
      ),
      click: () => send('open-link-in-orca-browser')
    })
  }
  template.push({
    label: openInLabel(
      link.externalDefaultName ??
        translateMain(
          'auto.components.terminal.pane.TerminalLinkActionPopover.systemBrowser',
          'System Browser'
        )
    ),
    click: () => send('open-link-externally')
  })
  if (link.browsers.length > 0) {
    template.push({
      label: translateMain('components.linkActions.openInSubmenu', 'Open in'),
      submenu: link.browsers.map((browser) => ({
        label: browser.name,
        click: () => send('open-link-externally', browser.id)
      }))
    })
  }
  template.push(
    {
      label: translateMain(
        'auto.components.terminal.pane.TerminalLinkActionPopover.copyLink',
        'Copy link'
      ),
      click: () => clipboard.writeText(link.url)
    },
    { type: 'separator' }
  )
  return template
}
