import { FEISHU_APP_ALREADY_CONNECTED } from '../../shared/bots/feishu-local'

/** Map the unique app reservation to a stable message the dialog can explain. */
export function feishuReservationError(error: unknown): string {
  return error instanceof Error && /UNIQUE constraint failed: bindings\.app/.test(error.message)
    ? FEISHU_APP_ALREADY_CONNECTED
    : 'Could not reserve this Feishu app for this bot'
}
