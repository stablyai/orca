import type { BrowserWindow } from 'electron'
import { hasMiniMaxSessionCookie } from '../../minimax/minimax-cookie-store'
import { hasMiniMaxApiKey } from '../../minimax/minimax-api-key-store'
import { hasZcodePlanApiKey } from '../../zcode/zcode-plan-api-key-store'
import { hasDeepSeekApiKey } from '../../deepseek/deepseek-api-key-store'
import { hasXiaomiMimoSessionCookie } from '../../xiaomi-mimo/xiaomi-mimo-cookie-store'
import { MIN_REFETCH_MS, type ActiveProviderState } from './service-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NormalizedCodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'

export function isCodexFullGateRecent(
  gate: {
    at: number
    generation: number
    target: NormalizedCodexAccountSelectionTarget
    reading: ProviderRateLimits | null
  } | null,
  currentGeneration: number,
  currentTarget: NormalizedCodexAccountSelectionTarget,
  reading: ProviderRateLimits | null,
  now: number
): boolean {
  if (
    !gate ||
    gate.generation !== currentGeneration ||
    gate.target.runtime !== currentTarget.runtime ||
    gate.target.wslDistro !== currentTarget.wslDistro ||
    gate.reading !== reading
  ) {
    return false
  }
  const elapsed = now - gate.at
  return elapsed >= 0 && elapsed < MIN_REFETCH_MS
}

export function isWatchedRateLimitWindow(
  usageViewers: number,
  mainWindow: BrowserWindow | null
): boolean {
  if (usageViewers > 0) {
    return true
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false
  }
  return mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused()
}

export function canBootstrapVisibleRateLimitWindow(
  mainWindow: BrowserWindow | null,
  activeProviders: readonly ActiveProviderState[]
): boolean {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    !mainWindow.isVisible() ||
    mainWindow.isMinimized()
  ) {
    return false
  }
  return activeProviders.length > 0 && activeProviders.every(({ limits }) => limits === null)
}

export async function readPersistedCredentialFlags(): Promise<{
  minimaxCookieConfigured: boolean
  minimaxApiKeyConfigured: boolean
  zcodePlanApiKeyConfigured: boolean
  deepseekApiKeyConfigured: boolean
  xiaomiMimoCookieConfigured: boolean
}> {
  const [
    minimaxCookieConfigured,
    minimaxApiKeyConfigured,
    zcodePlanApiKeyConfigured,
    deepseekApiKeyConfigured,
    xiaomiMimoCookieConfigured
  ] = await Promise.all([
    hasMiniMaxSessionCookie(),
    hasMiniMaxApiKey(),
    hasZcodePlanApiKey(),
    hasDeepSeekApiKey(),
    hasXiaomiMimoSessionCookie()
  ])
  return {
    minimaxCookieConfigured,
    minimaxApiKeyConfigured,
    zcodePlanApiKeyConfigured,
    deepseekApiKeyConfigured,
    xiaomiMimoCookieConfigured
  }
}

export function bindRateLimitWindowListeners(
  mainWindow: BrowserWindow,
  handlers: {
    onFocus: () => void
    onVisible: () => void
    onPause: () => void
    onClosed: () => void
  }
): () => void {
  const detach = (): void => {
    mainWindow.removeListener('focus', handlers.onFocus)
    mainWindow.removeListener('show', handlers.onVisible)
    mainWindow.removeListener('restore', handlers.onVisible)
    mainWindow.removeListener('blur', handlers.onPause)
    mainWindow.removeListener('hide', handlers.onPause)
    mainWindow.removeListener('minimize', handlers.onPause)
    mainWindow.removeListener('closed', onClosed)
  }
  const onClosed = (): void => {
    detach()
    handlers.onClosed()
  }
  mainWindow.on('focus', handlers.onFocus)
  mainWindow.on('show', handlers.onVisible)
  mainWindow.on('restore', handlers.onVisible)
  mainWindow.on('blur', handlers.onPause)
  mainWindow.on('hide', handlers.onPause)
  mainWindow.on('minimize', handlers.onPause)
  mainWindow.on('closed', onClosed)
  return detach
}
