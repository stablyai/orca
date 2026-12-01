import { useAppStore } from '@/store'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'

type PanelOwner = { open: (signal: AbortSignal) => void }
type Reveal = {
  tabId: string
  signal: AbortSignal
  select: (signal: AbortSignal) => boolean
  deliver: (signal: AbortSignal) => void
  onError: (error: unknown) => void
}

let panelOwner: PanelOwner | undefined
let panelAction = new AbortController()
let pendingReveal: Reveal | undefined
let cancelPendingReveal: (() => void) | undefined
let activeReveal: { tabId: string } | undefined

export function supersedeFloatingWorkspaceActivityReveal(): void {
  const previous = panelAction
  panelAction = new AbortController()
  activeReveal = undefined
  previous.abort()
}

export function getFloatingWorkspacePanelAction(): AbortSignal {
  return panelAction.signal
}

export function suppressFloatingWorkspaceRevealFocus(tabId?: string): boolean {
  // Preserve ownership through late mount even if the input that requested this reveal was canceled.
  return activeReveal !== undefined && (tabId === undefined || tabId === activeReveal.tabId)
}

function deliverReveal(): void {
  const reveal = pendingReveal
  const owner = panelOwner
  if (!owner || !reveal || reveal.signal.aborted) {
    return
  }
  cancelPendingReveal?.()
  const state = useAppStore.getState()
  if (state.settings?.floatingTerminalEnabled !== true) {
    return
  }
  const previousReveal = activeReveal
  const ownReveal = { tabId: reveal.tabId }
  activeReveal = ownReveal
  try {
    if (!reveal.select(reveal.signal) || reveal.signal.aborted) {
      return
    }
    if (!selectFloatingWorkspacePanelVisible(useAppStore.getState())) {
      owner.open(reveal.signal)
    }
    if (!reveal.signal.aborted && selectFloatingWorkspacePanelVisible(useAppStore.getState())) {
      reveal.deliver(reveal.signal)
    }
  } catch (error) {
    reveal.onError(error)
  } finally {
    if (
      activeReveal === ownReveal &&
      !selectFloatingWorkspacePanelVisible(useAppStore.getState())
    ) {
      activeReveal = previousReveal
    }
  }
}

export function requestFloatingWorkspaceActivityReveal(reveal: Reveal): void {
  if (reveal.signal.aborted) {
    return
  }
  cancelPendingReveal?.()
  const clear = (): void => {
    reveal.signal.removeEventListener('abort', clear)
    if (pendingReveal === reveal) {
      pendingReveal = undefined
      cancelPendingReveal = undefined
    }
  }
  pendingReveal = reveal
  cancelPendingReveal = clear
  reveal.signal.addEventListener('abort', clear, { once: true })
  deliverReveal()
}

export function registerFloatingWorkspaceActivityRevealOwner(open: PanelOwner['open']): () => void {
  const owner = { open }
  panelOwner = owner
  deliverReveal()
  return () => {
    if (panelOwner === owner) {
      panelOwner = undefined
    }
  }
}
