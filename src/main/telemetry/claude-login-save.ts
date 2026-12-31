import type { EventProps } from '#shared/telemetry/telemetry-event-classification'

export type LoginSaveResult = EventProps<'claude_login_save_on_close'>
export const loginSaves: { track?: (result: LoginSaveResult) => void } = {}
export const loginSaveResults: LoginSaveResult[] = []
