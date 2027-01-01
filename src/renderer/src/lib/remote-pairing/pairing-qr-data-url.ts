/** White the bitmap carries on each side, as in the desktop's own encoder; the Orca Mobile page aligns to it. */
const QUIET_ZONE_PX = 8

/** Renders a pairing URL as a QR data URL where no main process can; nulls when it will not fit. */
export async function encodePairingQrDataUrl(
  pairingUrl: string
): Promise<{ qrDataUrl: string | null; qrSize: number | null }> {
  try {
    const { default: QRCode } = await import('qrcode')
    const qrCode = QRCode.create(pairingUrl, { errorCorrectionLevel: 'M' })
    const qrSize = Math.min(256, Math.max(192, (qrCode.modules.size + 4) * 4))
    const qrDataUrl = await QRCode.toDataURL(pairingUrl, {
      errorCorrectionLevel: 'M',
      width: qrSize,
      // In modules, as the library wants it.
      margin: (QUIET_ZONE_PX * qrCode.modules.size) / (qrSize - 2 * QUIET_ZONE_PX),
      color: { dark: '#000000', light: '#ffffff' }
    })
    return { qrDataUrl, qrSize }
  } catch {
    return { qrDataUrl: null, qrSize: null }
  }
}
