import type { EventProps } from '#shared/telemetry/telemetry-event-classification'

type LoginSaveEvent = EventProps<'claude_login_save_on_close'>
export type LoginSaveResult = Omit<LoginSaveEvent, 'placement'>
export const loginSaves: { track?: (result: LoginSaveEvent) => void } = {}
export const loginSaveResults: LoginSaveResult[] = []
