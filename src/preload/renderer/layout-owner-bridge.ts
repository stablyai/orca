import { contextBridge } from 'electron'
import {
  LAYOUT_OWNER_GLOBAL,
  readLayoutOwnerArgument
} from '../../shared/workspace-layout/layout-owner-startup'

/** Substituted by the dark builds (config/dark-build-switches.cjs); undeclared elsewhere. */
declare const ORCA_LAYOUT_OWNER: 'window' | 'main' | undefined

/** Runs before any page script, so the renderer's switch module reads main's value at its first import. */
export function exposeLayoutOwner(argv: readonly string[]): void {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside dark builds; a bare read throws.
  if (typeof ORCA_LAYOUT_OWNER === 'undefined' || ORCA_LAYOUT_OWNER !== 'main') {
    return
  }
  const { owner, problem } = readLayoutOwnerArgument(argv)
  if (problem) {
    console.warn(`[layout-owner] ${problem}; using the ${owner} path`)
  }
  if (process.contextIsolated) {
    contextBridge.exposeInMainWorld(LAYOUT_OWNER_GLOBAL, owner)
  } else {
    Reflect.set(window, LAYOUT_OWNER_GLOBAL, owner)
  }
}
