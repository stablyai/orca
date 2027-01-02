import { hostWindowEvent } from '../host-window-event'

/** A host freed Codex history in the background, so a shown size re-reads. */
const codexHistorySizeChanged = hostWindowEvent('orca:codex-history-size-changed')

export const emitCodexHistorySizeChangedWindowEvent = codexHistorySizeChanged.emit
export const onCodexHistorySizeChanged = codexHistorySizeChanged.on
