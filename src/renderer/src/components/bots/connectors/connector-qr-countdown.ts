// Shared QR setup expiry countdown formatting for connector setup dialogs (Telegram, Feishu/Lark).
export const QR_COUNTDOWN_THRESHOLD_MS = 120_000

export function formatQrCountdown(remainingMs: number): string | null {
  if (remainingMs <= 0 || remainingMs >= QR_COUNTDOWN_THRESHOLD_MS) {
    return null
  }
  const totalSec = Math.ceil(remainingMs / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = String(totalSec % 60).padStart(2, '0')
  return `${mins}:${secs}`
}
