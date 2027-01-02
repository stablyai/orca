import { setExtraLigatures } from '@/lib/pane-manager/terminal-rendering/terminal-extra-ligatures'
import type { Terminal } from '@xterm/xterm'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { resolveTerminalLigaturesEnabled } from '../../../../../shared/terminal/appearance/terminal-ligatures'
import type { TerminalLigaturesAddon } from '@/lib/pane-manager/terminal-rendering/terminal-ligatures-addon'
import {
  getTerminalLigaturesAddonConstructor,
  primeTerminalLigaturesAddon
} from '@/lib/pane-manager/terminal-rendering/terminal-ligatures-addon-loader'

const ligatureAddonsByTerminal = new WeakMap<Terminal, TerminalLigaturesAddon>()
const ligatureDesiredByTerminal = new WeakMap<Terminal, boolean>()

function attachPreviewLigatures(terminal: Terminal): void {
  if (!ligatureDesiredByTerminal.get(terminal) || ligatureAddonsByTerminal.has(terminal)) {
    return
  }
  const Addon = getTerminalLigaturesAddonConstructor()
  if (!Addon || !terminal.element?.isConnected) {
    return
  }
  try {
    const addon = new Addon()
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
  settings: GlobalSettings | null
): void {
  const enabled = resolveTerminalLigaturesEnabled(
    settings?.terminalLigatures,
    settings?.terminalFontFamily
  )
  setExtraLigatures(terminal, settings?.terminalExtraLigatures)
  ligatureDesiredByTerminal.set(terminal, enabled)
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
  if (attached) {
    return
  }
  if (getTerminalLigaturesAddonConstructor()) {
    attachPreviewLigatures(terminal)
  } else {
    void primeTerminalLigaturesAddon().then(() => {
      attachPreviewLigatures(terminal)
    })
  }
}
