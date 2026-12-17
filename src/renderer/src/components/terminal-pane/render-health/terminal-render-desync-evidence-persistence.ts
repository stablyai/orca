import type { SentinelEvidence } from './terminal-render-desync-snapshot'

/** Persist before recovery; failed writes leave the live pane as the only evidence, so callers recover only with a returned capture directory. */
export async function persistCorruptEvidence(entry: SentinelEvidence): Promise<string | null> {
  const pngDataUrl = entry.livePngDataUrl
  const bufferText = entry.bufferText
  try {
    if (!pngDataUrl || bufferText == null) {
      throw new Error('Render-desync evidence payload was released before persistence')
    }
    const persisted = await window.api.app.writeTerminalRenderDesyncEvidence({
      captureId: entry.captureId,
      phase: 'corrupt',
      pngDataUrl,
      metadata: {
        paneKey: entry.paneKey,
        when: entry.when,
        divergence: entry.divergence,
        paused: entry.paused,
        trigger: entry.trigger,
        rendererState: entry.rendererState,
        weightProbe: entry.weightProbe,
        bufferText
      }
    })
    entry.persistedDirectory = persisted.directory
    return persisted.directory
  } catch (error) {
    console.error('[terminal] could not persist render-desync evidence; leaving pane intact', error)
    return null
  } finally {
    // Release duplicate canvas data after either persistence or failure; the live pane remains intact on failure.
    entry.livePngDataUrl = undefined
    entry.bufferText = undefined
  }
}

export async function persistHealedReference(
  captureId: string,
  canvas: HTMLCanvasElement
): Promise<void> {
  try {
    await window.api.app.writeTerminalRenderDesyncEvidence({
      captureId,
      phase: 'healed',
      pngDataUrl: canvas.toDataURL(),
      metadata: { when: Date.now() }
    })
  } catch (error) {
    console.error('[terminal] could not persist healed render reference', error)
  }
}
