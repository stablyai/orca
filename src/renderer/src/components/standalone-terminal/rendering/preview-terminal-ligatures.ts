import { currentWindowKind } from '@/lib/workspace/ownership/window-ownership-identity'
import type { Terminal } from '@xterm/xterm'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  resolveTerminalLigaturesEnabled,
  resolveTerminalLigaturesUseFontGsub
} from '../../../../../shared/terminal/appearance/terminal-ligatures'
import type { TerminalLigaturesAddon } from '@/lib/pane-manager/terminal-rendering/terminal-ligatures-addon'
import {
  getTerminalLigaturesAddonConstructor,
  primeTerminalLigaturesAddon
} from '@/lib/pane-manager/terminal-rendering/terminal-ligatures-addon-loader'

const ligatureAddonsByTerminal = new WeakMap<Terminal, TerminalLigaturesAddon>()
const ligatureDesiredByTerminal = new WeakMap<
  Terminal,
  { enabled: boolean; useFontGsub: boolean }
>()
function attachPreviewLigatures(terminal: Terminal): void {
  const desired = ligatureDesiredByTerminal.get(terminal)
  if (!desired?.enabled) {
    return
  }
  const attached = ligatureAddonsByTerminal.get(terminal)
  if (attached) {
    return
  }
  const Addon = getTerminalLigaturesAddonConstructor()
  if (!Addon || !terminal.element?.isConnected) {
    return
  }
  try {
    const addon = new Addon({ useFontGsub: desired.useFontGsub })
    terminal.loadAddon(addon)
    ligatureAddonsByTerminal.set(terminal, addon)
    // Why: ligatures can turn on after rows rendered; force a glyph-run recompute.
    terminal.refresh(0, terminal.rows - 1)
  } catch {
    /* ignore: ligatures are cosmetic, never fail the preview over them */
  }
}

/** Match live pane ligature settings; DOM previews need no WebGL atlas rebuild. */
export function syncPreviewTerminalLigatures(
  terminal: Terminal,
  settings: Pick<GlobalSettings, 'terminalLigatures' | 'terminalFontFamily'> | null
): void {
  const enabled = resolveTerminalLigaturesEnabled(
    settings?.terminalLigatures,
    settings?.terminalFontFamily
  )
  const useFontGsub =
    // The isolated dashboard partition denies local font access.
    currentWindowKind() !== 'dashboard' &&
    resolveTerminalLigaturesUseFontGsub(settings?.terminalLigatures)
  const desired = { enabled, useFontGsub }
  const previousDesired = ligatureDesiredByTerminal.get(terminal)
  ligatureDesiredByTerminal.set(terminal, desired)
  const attached = ligatureAddonsByTerminal.get(terminal)
  if (!enabled) {
    if (attached) {
      try {
        attached.dispose()
      } catch {}
      ligatureAddonsByTerminal.delete(terminal)
    }
    return
  }
  if (
    attached &&
    previousDesired?.useFontGsub === useFontGsub &&
    previousDesired.enabled === enabled
  ) {
    return
  }
  if (attached) {
    try {
      attached.dispose()
    } catch {}
    ligatureAddonsByTerminal.delete(terminal)
  }
  if (getTerminalLigaturesAddonConstructor()) {
    attachPreviewLigatures(terminal)
  } else {
    void primeTerminalLigaturesAddon().then(() => {
      attachPreviewLigatures(terminal)
    })
  }
}
