import { AntigravityChatAuthConfigSchema } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { noteRestartAuthChange } from './agy-restart-selection'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { assertAntigravityChatAuthPublished } from './antigravity-chat-auth-publication'

/** Whether new chats run on agy's own home and login: only the Google account method. Every other
 *  choice, a malformed one, or one still being saved runs on Orca's home, whose settings.json
 *  names the method agy then uses. */
export function savedChatAuthMethod(value: unknown): string | null {
  try {
    assertAntigravityChatAuthPublished(value)
  } catch {
    return null
  }
  const parsed = AntigravityChatAuthConfigSchema.safeParse(
    value === undefined ? { method: 'oauth-personal' } : value
  )
  return parsed.success ? parsed.data.method : null
}

export const savedChatAuthIsPersonal = (value: unknown): boolean =>
  savedChatAuthMethod(value) === 'oauth-personal'

export const savedChatAuthUsesGeminiApiKey = (value: unknown): boolean =>
  savedChatAuthMethod(value) === 'gemini-api-key'

/** Google sign-in, personal or Enterprise: chats use agy's own login, wherever they run. */
export function savedChatAuthUsesAgyLogin(value: unknown): boolean {
  const method = savedChatAuthMethod(value)
  return method === 'oauth-personal' || method === 'oauth-business'
}

/** Non-Google methods agy can apply in-memory via ACP `authenticate` on an existing `~/.gemini` chat. */
export function savedChatAuthOverridesAgyHost(
  value: unknown
): value is
  | { method: 'gemini-api-key' }
  | { method: 'agent-platform'; gcpProject?: string; gcpLocation?: string } {
  const method = savedChatAuthMethod(value)
  return method === 'gemini-api-key' || method === 'agent-platform'
}

let lastRunsInOrcaHome = false
const agyOrcaHomeListeners = new Set<() => void>()

export const lastAntigravityChatRunsInOrcaHome = (): boolean => lastRunsInOrcaHome

/** Where new chats run on this host for the saved method: agy's own home (true) or Orca's. */
export function antigravityChatRunsOnAgyHome(savedAuth: unknown): boolean {
  const personal = savedChatAuthIsPersonal(savedAuth)
  lastRunsInOrcaHome = !personal
  return personal
}

export { antigravityAgyOrcaHomeRevision } from './agy-restart-selection'

export function onAntigravityAgyOrcaHomeChanged(listener: () => void): () => void {
  agyOrcaHomeListeners.add(listener)
  return () => agyOrcaHomeListeners.delete(listener)
}

export function onAntigravityChatApiKeyChanged(): void {
  noteRestartAuthChange('key')
  agyOrcaHomeListeners.forEach((listener) => listener())
}

const chatAuthChangeListeners = new Set<() => void>()

export function onAntigravityChatAuthChanged(listener: () => void): () => void {
  chatAuthChangeListeners.add(listener)
  return () => chatAuthChangeListeners.delete(listener)
}

export function emitAntigravityChatAuthChanged(): void {
  chatAuthChangeListeners.forEach((listener) => listener())
}

export function publishAntigravitySignInAuth(auth: 'signedIn' | 'signedOut' | 'unknown'): void {
  const shown = antigravityChatSignIn.get().value
  if (shown.auth !== auth) {
    antigravityChatSignIn.set({ ...shown, auth })
  }
}
