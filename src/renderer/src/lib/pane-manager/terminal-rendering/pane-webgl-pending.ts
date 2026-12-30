import type { ManagedPane, ManagedPaneInternal } from '../pane-manager-types'

export type PendingWebglAttach = { pane: ManagedPaneInternal; reservation?: 'prewarm' }

export const panesAwaitingWebglAddon = new Map<ManagedPane['terminal'], PendingWebglAttach>()

export const isPaneAwaitingWebglAddon = (pane: Pick<ManagedPane, 'terminal'>): boolean =>
  panesAwaitingWebglAddon.has(pane.terminal)
