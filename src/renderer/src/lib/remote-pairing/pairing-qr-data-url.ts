/** Renders a pairing URL as a QR data URL where no main process can; nulls when it will not fit. */
export async function encodePairingQrDataUrl(
  pairingUrl: string
): Promise<{ qrDataUrl: string | null; qrSize: number | null }> {
  try {
    const [{ createQrMatrix }, { renderQrBrowserPngDataUrl }] = await Promise.all([
      import('#shared/qr/qr'),
      import('./qr-canvas-data-url')
    ])
    const matrix = createQrMatrix(pairingUrl, 'M')
    const qrSize = Math.min(256, Math.max(192, (matrix.size + 4) * 4))
    const qrDataUrl = renderQrBrowserPngDataUrl(matrix, { width: qrSize, margin: 2 })
    return { qrDataUrl, qrSize }
  } catch {
    return { qrDataUrl: null, qrSize: null }
  }
}
