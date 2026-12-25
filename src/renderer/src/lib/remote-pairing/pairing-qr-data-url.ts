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
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' }
    })
    return { qrDataUrl, qrSize }
  } catch {
    return { qrDataUrl: null, qrSize: null }
  }
}
