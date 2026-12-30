import type * as XtermHeadlessModule from '@xterm/headless'
import type * as XtermSerializeModule from '@xterm/addon-serialize'
import { bindXtermFastPath } from './xterm-fast-path-switch'

type XtermHeadless = typeof XtermHeadlessModule
type XtermSerialize = typeof XtermSerializeModule

declare const __ORCA_BUN_AOT__: boolean | undefined

let xtermHeadlessModule: XtermHeadless | null = null
let xtermSerializeModule: XtermSerialize | null = null

function ensureXtermWindowPolyfill(): void {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    return
  }
  // ELECTRON_RUN_AS_NODE lacks the window global @xterm/headless's environment check expects.
  if (globalThis.window === undefined) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node globalThis is an extensible object; assigning the browser window alias is guarded by an undefined check.
    ;(globalThis as Record<string, unknown>).window = globalThis
  }
}

export function loadXtermHeadless(): XtermHeadless {
  if (!xtermHeadlessModule) {
    ensureXtermWindowPolyfill()
    // oxlint-disable-next-line typescript/no-require-imports, typescript/consistent-type-assertions -- SAFETY: @xterm/headless is statically bundled by Rolldown/Bun and matches its published type declarations.
    const loaded = require('@xterm/headless') as XtermHeadless
    bindXtermFastPath((on) => loaded.Terminal.setFastPath(on))
    xtermHeadlessModule = loaded
  }
  return xtermHeadlessModule
}

export function loadXtermSerialize(): XtermSerialize {
  if (!xtermSerializeModule) {
    ensureXtermWindowPolyfill()
    // oxlint-disable-next-line typescript/no-require-imports, typescript/consistent-type-assertions -- SAFETY: @xterm/addon-serialize is statically bundled by Rolldown/Bun and matches its published type declarations.
    xtermSerializeModule = require('@xterm/addon-serialize') as XtermSerialize
  }
  return xtermSerializeModule
}
