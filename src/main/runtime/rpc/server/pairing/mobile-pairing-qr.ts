export type MobilePairingQrResult =
  | { ok: true; qrDataUrl: string; qrSize: number }
  | { ok: false; reason: 'encoding_failed' }

const QUIET_ZONE_MODULES = 4
const MODULE_PITCH_PX = 2

export async function encodeMobilePairingQr(pairingUrl: string): Promise<MobilePairingQrResult> {
  try {
    const { createQrMatrix, encodeQrPngDataUrl } = await import('#shared/qr/qr')
    const matrix = createQrMatrix(pairingUrl, 'M')
    const qrSize = (matrix.size + QUIET_ZONE_MODULES * 2) * MODULE_PITCH_PX
    const qrDataUrl = encodeQrPngDataUrl(matrix, {
      margin: QUIET_ZONE_MODULES,
      scale: MODULE_PITCH_PX
    })
    return { ok: true, qrDataUrl, qrSize }
  } catch {
    return { ok: false, reason: 'encoding_failed' }
  }
}
